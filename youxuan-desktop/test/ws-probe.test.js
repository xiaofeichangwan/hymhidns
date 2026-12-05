/**
 * test/ws-probe.test.js — WS 握手探测的测试（node:test，阶段一第 1 项）
 *
 * 分三层：
 *  1. 分类逻辑单测：注入 mock 传输，覆盖判定矩阵的每一档，并验证请求里
 *     没有任何 UUID、SNI 与 Host 用的是传入的隧道域名、Sec-WebSocket-Key
 *     是合法 base64。
 *  2. 集成测试：本机回环 TLS 服务器（test/fixtures 的自签证书，127.0.0.1
 *     不走沙箱出口代理，结果真实可信），按剧本回 101/400/502，跑真实默认
 *     传输验证端到端；另有黑洞端口（超时）与未监听端口（TCP 拒绝）。
 *  3. 批量测试：mock 验证并发上限与启动间隔（Top 6，间隔只在测试里调小）。
 *
 * 对照 IP（8.218.70.238 应判不可用、219.76.13.177 应判可用）只写成文档化
 * 的期望，不在这里发真实探测——沙箱出口走代理，对公网 IP 的任何探测数字
 * 都是假的；真实验证只能由 Lei 在他自己的网络上跑。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const tls = require("tls");
const fs = require("fs");
const path = require("path");

const probe = require("../probe");

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SNI = "aws.zupi.eu.cc";
const WS_PATH = "/vless-argo";

/* ---------- mock 传输 ---------- */

/**
 * 造一个 mock wsTransport：按剧本返回 {status, headers}，或 reject 一个 Error。
 * 每次调用都记下入参（ip/port/sni/path/request/key），供断言检查请求内容。
 * opts.delayMs 可模拟耗时；opts.error 可指定 reject 的 Error。
 */
function mockTransport(script) {
  const calls = [];
  const fn = (ip, port, o) => {
    calls.push({ ip, port, sni: o.sni, path: o.path, request: o.request, key: o.key, timeoutMs: o.timeoutMs });
    if (script.error) return Promise.reject(script.error);
    const delay = script.delayMs || 0;
    return new Promise((resolve) => setTimeout(
      () => resolve({ status: script.status, headers: script.headers || {} }), delay));
  };
  fn.calls = calls;
  return fn;
}

/** 断言一次 WS 升级请求：没有 UUID、Host/SNI 是隧道域名、Key 是合法 base64 */
function assertCleanHandshake(call, sni, reqPath) {
  assert.ok(call, "mock transport should have been called");
  assert.equal(call.sni, sni);
  assert.equal(call.path, reqPath);
  assert.match(call.request, new RegExp("^GET " + reqPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " HTTP/1\\.1\r\n"));
  assert.match(call.request, new RegExp("Host: " + sni.replace(/\./g, "\\.") + "\r\n"));
  assert.match(call.request, /Upgrade: websocket\r\n/i);
  assert.match(call.request, /Connection: Upgrade\r\n/i);
  assert.match(call.request, /Sec-WebSocket-Version: 13\r\n/);
  assert.ok(!UUID_RE.test(call.request), "request must not contain any UUID: " + call.request);
  assert.ok(!/uuid/i.test(call.request), "request must not mention uuid at all");
  // 请求行里的 /vless-argo 是路径本身（不是 VLESS 头）；头行里不许出现 VLESS
  const headerLines = call.request.split("\r\n").slice(1);
  assert.ok(!headerLines.some((l) => /vless/i.test(l)), "no header line may mention VLESS");
  // Sec-WebSocket-Key 是随机 16 字节 base64（解出来正好 16 字节）
  const key = call.key;
  assert.equal(typeof key, "string");
  assert.equal(Buffer.from(key, "base64").length, 16, "key=" + key);
  assert.match(call.request, new RegExp("Sec-WebSocket-Key: " + key.replace(/[+/=]/g, (c) => "\\" + c) + "\r\n"));
}

/* ---------- 1. 请求构造 ---------- */

test("buildWsHandshakeRequest: 请求干净、无 UUID、Key 是 16 字节 base64", () => {
  const a = probe.buildWsHandshakeRequest(SNI, WS_PATH);
  const b = probe.buildWsHandshakeRequest(SNI, WS_PATH);
  assert.notEqual(a.key, b.key, "每次 Key 都要重新随机");
  assertCleanHandshake({ sni: SNI, path: WS_PATH, request: a.request, key: a.key }, SNI, WS_PATH);
});

/* ---------- 2. 分类逻辑（mock 传输） ---------- */

test("wsProbe: 101 → 可用 ws-101", async () => {
  const t = mockTransport({ status: 101, headers: {} });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, true);
  assert.equal(r.code, "ws-101");
  assert.equal(r.status, 101);
  assert.equal(typeof r.ms, "number");
  assert.ok(r.ms >= 0);
  assertCleanHandshake(t.calls[0], SNI, WS_PATH);
});

test("wsProbe: 400 → 可用 ws-400-origin（到了源站）", async () => {
  const t = mockTransport({ status: 400, headers: { "cf-ray": "abc123-HKG" } });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, true);
  assert.equal(r.code, "ws-400-origin");
  assert.equal(r.status, 400);
  assert.equal(r.cfRay, "abc123-HKG");
  assertCleanHandshake(t.calls[0], SNI, WS_PATH);
});

test("wsProbe: 404 且有 CF-Ray → 可用 ws-404-origin（到了源站、路径不对）", async () => {
  const t = mockTransport({ status: 404, headers: { "cf-ray": "xyz-HKG" } });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, true);
  assert.equal(r.code, "ws-404-origin");
  assert.equal(r.cfRay, "xyz-HKG");
});

test("wsProbe: 404 但没有 CF-Ray → 不可用 ws-404-no-ray（没证据到源站）", async () => {
  const t = mockTransport({ status: 404, headers: {} });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, false);
  assert.equal(r.code, "ws-404-no-ray");
});

test("wsProbe: 502 → ok:null tunnel-error（隧道问题，不是 IP 问题）", async () => {
  const t = mockTransport({ status: 502, headers: { "cf-ray": "r1-HKG" } });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, null);
  assert.equal(r.code, "tunnel-error");
  assert.equal(r.status, 502);
  assert.equal(r.cfRay, "r1-HKG");
});

test("wsProbe: 521 → ok:null tunnel-error", async () => {
  const t = mockTransport({ status: 521, headers: {} });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, null);
  assert.equal(r.code, "tunnel-error");
  assert.equal(r.status, 521);
});

test("wsProbe: 1034 → 不可用 edge-restricted", async () => {
  const t = mockTransport({ status: 1034, headers: {} });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, false);
  assert.equal(r.code, "edge-restricted");
});

test("wsProbe: 403 → 不可用 forbidden", async () => {
  const t = mockTransport({ status: 403, headers: {} });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, false);
  assert.equal(r.code, "forbidden");
});

test("wsProbe: 超时 → 不可用 timeout", async () => {
  const t = mockTransport({ error: new Error("timeout") });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, false);
  assert.equal(r.code, "timeout");
  assert.equal(r.status, null);
  assert.equal(r.cfRay, null);
});

test("wsProbe: 连接重置 → 不可用 tcp-error:ECONNRESET", async () => {
  const t = mockTransport({ error: new Error("tcp-error:ECONNRESET") });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, false);
  assert.equal(r.code, "tcp-error:ECONNRESET");
});

test("wsProbe: TLS 失败 → 不可用 tls-error", async () => {
  const t = mockTransport({ error: new Error("tls-error:ECONNRESET") });
  const r = await probe.wsProbe("1.2.3.4", { sni: SNI, path: WS_PATH }, { wsTransport: t });
  assert.equal(r.ok, false);
  assert.equal(r.code, "tls-error:ECONNRESET");
});

test("classifyWsResponse: 判定矩阵直接测", () => {
  assert.deepEqual(probe.classifyWsResponse(101, {}), { ok: true, code: "ws-101", status: 101, cfRay: null });
  assert.deepEqual(probe.classifyWsResponse(400, {}), { ok: true, code: "ws-400-origin", status: 400, cfRay: null });
  assert.deepEqual(probe.classifyWsResponse(404, { "cf-ray": "r" }), { ok: true, code: "ws-404-origin", status: 404, cfRay: "r" });
  assert.deepEqual(probe.classifyWsResponse(404, {}), { ok: false, code: "ws-404-no-ray", status: 404, cfRay: null });
  assert.deepEqual(probe.classifyWsResponse(502, {}), { ok: null, code: "tunnel-error", status: 502, cfRay: null });
  assert.deepEqual(probe.classifyWsResponse(521, {}), { ok: null, code: "tunnel-error", status: 521, cfRay: null });
  /* N1（1.3.5/v31）：429 限流与 503/504 过载改判 ok:null，不再记 IP 不可用 */
  assert.deepEqual(probe.classifyWsResponse(429, {}), { ok: null, code: "rate-limited", status: 429, cfRay: null });
  assert.deepEqual(probe.classifyWsResponse(503, {}), { ok: null, code: "tunnel-error", status: 503, cfRay: null });
  assert.deepEqual(probe.classifyWsResponse(504, {}), { ok: null, code: "tunnel-error", status: 504, cfRay: null });
  assert.deepEqual(probe.classifyWsResponse(1034, {}), { ok: false, code: "edge-restricted", status: 1034, cfRay: null });
  assert.deepEqual(probe.classifyWsResponse(403, {}), { ok: false, code: "forbidden", status: 403, cfRay: null });
});

test("wsProbe: 默认 SNI/路径与非法输入回退", async () => {
  const t = mockTransport({ status: 101, headers: {} });
  const r = await probe.wsProbe("1.2.3.4", {}, { wsTransport: t });
  assert.equal(r.ok, true);
  assert.equal(t.calls[0].sni, probe.WS_DEFAULT_SNI);
  assert.equal(t.calls[0].path, probe.WS_DEFAULT_PATH);
  assert.equal(probe.WS_DEFAULT_SNI, "aws.zupi.eu.cc");
  assert.equal(probe.WS_DEFAULT_PATH, "/vless-argo");
  // 非法 SNI（含空格）与非法路径（不以 / 开头）都回默认，不拼进请求
  const t2 = mockTransport({ status: 101, headers: {} });
  await probe.wsProbe("1.2.3.4", { sni: "bad sni", path: "vless-argo" }, { wsTransport: t2 });
  assert.equal(t2.calls[0].sni, probe.WS_DEFAULT_SNI);
  assert.equal(t2.calls[0].path, probe.WS_DEFAULT_PATH);
});

/* ---------- 3. 集成测试：本机回环 TLS 服务器 + 真实默认传输 ---------- */

const FIX = path.join(__dirname, "fixtures");

function httpResponse(status, statusText, headers, body) {
  const h = Object.keys(headers).map((k) => k + ": " + headers[k]).join("\r\n");
  return Buffer.concat([Buffer.from("HTTP/1.1 " + status + " " + statusText + "\r\n" + h + "\r\n\r\n"), Buffer.isBuffer(body) ? body : Buffer.from(body)]);
}

let tlsPort;
let tlsServer;
let blackholePort;
let blackholeServer;
let scenario = 101; // 服务器按这个剧本回包
let lastRequest = null; // 服务器收到的最后一次 WS 升级请求原文

test.before(async () => {
  /* 1.3.7：自签证书对改成运行时生成（openssl），仓库里不再放私钥 */
  const pair = require("./fixtures/tls").selfSignedPair();
  tlsServer = tls.createServer({ key: pair.key, cert: pair.cert }, (sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const text = buf.toString("utf8");
      if (text.indexOf("\r\n\r\n") < 0) return;
      lastRequest = text;
      if (scenario === 101) {
        sock.end(httpResponse(101, "Switching Protocols", {
          Upgrade: "websocket", Connection: "Upgrade",
          "Sec-WebSocket-Accept": "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=",
        }, ""));
      } else if (scenario === 400) {
        sock.end(httpResponse(400, "Bad Request", { "CF-Ray": "test-ray-HKG", "Content-Length": 0 }, ""));
      } else if (scenario === 502) {
        sock.end(httpResponse(502, "Bad Gateway", { "CF-Ray": "test-ray-HKG", "Content-Length": 0 }, ""));
      } else {
        sock.end(httpResponse(404, "Not Found", { "Content-Length": 0 }, ""));
      }
    });
  });
  await new Promise((res) => tlsServer.listen(0, "127.0.0.1", res));
  tlsPort = tlsServer.address().port;

  // 黑洞服务器：接受 TCP 但永远不说话（TLS 握手挂起 → 整体超时）
  blackholeServer = net.createServer((sock) => { sock.on("data", () => {}); });
  await new Promise((res) => blackholeServer.listen(0, "127.0.0.1", res));
  blackholePort = blackholeServer.address().port;
});

test.after(async () => {
  await new Promise((res) => tlsServer.close(res));
  await new Promise((res) => blackholeServer.close(res));
});

test("集成：真实传输 + 本机 TLS 服务器回 101 → ws-101", async () => {
  scenario = 101;
  lastRequest = null;
  const r = await probe.wsProbe("127.0.0.1", { port: tlsPort, sni: SNI, path: WS_PATH, timeoutMs: 5000 });
  assert.equal(r.ok, true);
  assert.equal(r.code, "ws-101");
  assert.equal(r.status, 101);
  assert.equal(typeof r.ms, "number");
  assert.ok(r.ms >= 0 && r.ms < 5000, "ms=" + r.ms);
  // 服务器端看到的请求：Host 是隧道域名、带 WS 升级头、没有任何 UUID
  assert.ok(lastRequest, "server should have received a request");
  assert.match(lastRequest, new RegExp("^GET " + WS_PATH.replace(/\//g, "\\/") + " HTTP/1\\.1\r\n"));
  assert.match(lastRequest, new RegExp("Host: " + SNI.replace(/\./g, "\\.") + "\r\n"));
  assert.match(lastRequest, /Upgrade: websocket\r\n/i);
  assert.match(lastRequest, /Sec-WebSocket-Version: 13\r\n/);
  assert.ok(!UUID_RE.test(lastRequest), "real request must not contain a UUID");
  assert.ok(!/uuid/i.test(lastRequest));
  const keyMatch = /Sec-WebSocket-Key: (\S+)\r\n/.exec(lastRequest);
  assert.ok(keyMatch, "Sec-WebSocket-Key present");
  assert.equal(Buffer.from(keyMatch[1], "base64").length, 16);
});

test("集成：真实传输 + 本机 TLS 服务器回 400 → ws-400-origin", async () => {
  scenario = 400;
  const r = await probe.wsProbe("127.0.0.1", { port: tlsPort, sni: SNI, path: WS_PATH, timeoutMs: 5000 });
  assert.equal(r.ok, true);
  assert.equal(r.code, "ws-400-origin");
  assert.equal(r.status, 400);
  assert.equal(r.cfRay, "test-ray-HKG");
});

test("集成：真实传输 + 本机 TLS 服务器回 502 → ok:null tunnel-error", async () => {
  scenario = 502;
  const r = await probe.wsProbe("127.0.0.1", { port: tlsPort, sni: SNI, path: WS_PATH, timeoutMs: 5000 });
  assert.equal(r.ok, null);
  assert.equal(r.code, "tunnel-error");
  assert.equal(r.status, 502);
});

test("集成：真实传输 + 黑洞端口 → 超时 timeout", async () => {
  const r = await probe.wsProbe("127.0.0.1", { port: blackholePort, sni: SNI, path: WS_PATH, timeoutMs: 600 });
  assert.equal(r.ok, false);
  assert.equal(r.code, "timeout");
  assert.ok(r.ms >= 500 && r.ms < 3000, "ms=" + r.ms);
});

test("集成：真实传输 + 未监听端口 → tcp-error:ECONNREFUSED", async () => {
  const r = await probe.wsProbe("127.0.0.1", { port: 59996, sni: SNI, path: WS_PATH, timeoutMs: 3000 });
  assert.equal(r.ok, false);
  assert.equal(r.code, "tcp-error:ECONNREFUSED");
});

/* ---------- 4. 批量测试（mock，间隔只在测试里调小） ---------- */

function batchMockTransport(plan, tracker) {
  // plan: ip -> {status, headers} 或 Error；tracker 记开始时间与并发
  const fn = (ip, port, o) => {
    const startedAt = Date.now();
    tracker.starts.push({ ip, at: startedAt });
    tracker.active++;
    tracker.maxActive = Math.max(tracker.maxActive, tracker.active);
    const entry = plan[ip];
    const delay = 120; // 模拟一次探测耗时，让并发可观测
    return new Promise((resolve, reject) => setTimeout(() => {
      tracker.active--;
      if (entry instanceof Error) reject(entry);
      else resolve({ status: entry.status, headers: entry.headers || {} });
    }, delay));
  };
  return fn;
}

test("wsProbeBatch: 并发上限 5、启动间隔可观测、结果与输入同序", async () => {
  const ips = ["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5", "10.0.0.6"];
  const plan = {};
  ips.forEach((ip, i) => { plan[ip] = { status: i % 2 === 0 ? 101 : 400, headers: {} }; });
  const tracker = { starts: [], active: 0, maxActive: 0 };
  const t0 = Date.now();
  const results = await probe.wsProbeBatch(ips, {
    sni: SNI, path: WS_PATH, timeoutMs: 5000,
    concurrency: 5, startIntervalMs: 50, // 只在测试里调小；生产默认 3000ms
  }, { wsTransport: batchMockTransport(plan, tracker) });
  const elapsed = Date.now() - t0;
  assert.equal(results.length, 6);
  assert.deepEqual(results.map((r) => r.ip), ips, "结果与输入同序");
  assert.ok(results.every((r) => r.ok === true), JSON.stringify(results));
  assert.ok(tracker.maxActive <= 5, "maxActive=" + tracker.maxActive);
  assert.ok(tracker.maxActive > 1, "maxActive=" + tracker.maxActive + "（应有并行）");
  // 启动间隔：相邻两次启动差 ≥ 间隔（留 15ms 计时误差）
  const starts = tracker.starts.slice().sort((a, b) => a.at - b.at).map((s) => s.at);
  for (let i = 1; i < starts.length; i++) {
    assert.ok(starts[i] - starts[i - 1] >= 50 - 15, "start gap " + (starts[i] - starts[i - 1]) + "ms");
  }
  // 6 个、间隔 50ms、并发 5：总耗时应远小于串行（6×120=720ms 只是下限参考，
  // 关键是 elapsed < 串行耗时 6×(120+50)=1020ms 的量级内且 > 0）
  assert.ok(elapsed > 0 && elapsed < 6000, "elapsed=" + elapsed);
});

test("wsProbeBatch: 单个失败不拖住整批，隧道问题单独记 ok:null", async () => {
  const ips = ["10.0.1.1", "10.0.1.2", "10.0.1.3", "10.0.1.4"];
  const plan = {
    "10.0.1.1": { status: 101, headers: {} },
    "10.0.1.2": new Error("timeout"),
    "10.0.1.3": { status: 502, headers: { "cf-ray": "r" } },
    "10.0.1.4": { status: 400, headers: {} },
  };
  const tracker = { starts: [], active: 0, maxActive: 0 };
  const results = await probe.wsProbeBatch(ips, {
    sni: SNI, path: WS_PATH, timeoutMs: 5000,
    concurrency: 2, startIntervalMs: 10,
  }, { wsTransport: batchMockTransport(plan, tracker) });
  assert.equal(results.length, 4);
  assert.deepEqual(results.map((r) => r.ip), ips);
  assert.equal(results[0].ok, true);
  assert.equal(results[0].code, "ws-101");
  assert.equal(results[1].ok, false);
  assert.equal(results[1].code, "timeout");
  assert.equal(results[2].ok, null, "502 必须记 ok:null，不能算 IP 失败");
  assert.equal(results[2].code, "tunnel-error");
  assert.equal(results[3].ok, true);
  assert.equal(results[3].code, "ws-400-origin");
});

test("wsProbeBatch: 空列表返回空数组", async () => {
  const r = await probe.wsProbeBatch([], { sni: SNI, path: WS_PATH }, { wsTransport: mockTransport({ status: 101 }) });
  assert.deepEqual(r, []);
});

test("wsProbeBatch: 默认常量是并发 5、间隔 3000ms、超时 5000ms", () => {
  assert.equal(probe.WS_PROBE_MAX_CONCURRENCY, 5);
  assert.equal(probe.WS_PROBE_START_INTERVAL_MS, 3000);
  assert.equal(probe.WS_DEFAULT_TIMEOUT_MS, 5000);
  assert.equal(probe.WS_PROBE_TOP_N, 30);
});

/* ---------- 5. 对照 IP：只写文档化期望，不发真实探测 ---------- */

/**
 * 对照 IP 的期望（计划 §三/阶段一第 1 项）：
 *   8.218.70.238（阿里云香港反代）应判不可用；
 *   219.76.13.177（真 CF HKG）应判可用。
 * 这个测试只断言“期望被如实记录”，不发任何网络请求——沙箱出口走代理，
 * 对公网 IP 的探测数字全是假的；真实验证只能由 Lei 在他自己的网络上跑
 * （桌面版里对保留名单跑 __yxWsProbeStage，看这两个 IP 的 wsOk/wsCode）。
 */
const CONTROL_EXPECTATIONS = {
  "8.218.70.238": { ok: false, note: "阿里云香港反代，v2rayN -1，应判不可用" },
  "219.76.13.177": { ok: true, note: "真 CF HKG，应判可用" },
};

test("对照 IP：文档化期望（不发真实探测，真实验证待 Lei 在自己线路上跑）", () => {
  assert.equal(CONTROL_EXPECTATIONS["8.218.70.238"].ok, false);
  assert.equal(CONTROL_EXPECTATIONS["219.76.13.177"].ok, true);
  // 两个对照 IP 都在期望表里，没有第三个——期望表就是全部对照
  assert.deepEqual(Object.keys(CONTROL_EXPECTATIONS).sort(), ["219.76.13.177", "8.218.70.238"]);
});
