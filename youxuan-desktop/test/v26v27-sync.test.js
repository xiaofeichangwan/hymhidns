/**
 * test/v26v27-sync.test.js — 网页版 v26/v27/v28 同步进桌面版 1.3.0 的定向测试（node:test）
 *
 * 覆盖：桌面 B1–B10（B1/B3/B4/B6/B7 主进程；B2/B3/B5/B9/B10 desktop.js；
 * B8 probe.js）+ v26 IPDB + v27 解析器/权重/stack/端口过滤/重试 + v28
 * renderer 移植（CIDR 带 tag、mergeEntries empty、CSV download_src、
 * composedRemark "(线路)"、scoreParts、buildNodeLinks {links}/{error}）。
 * 渲染器函数与 v25 测试一样从交付文件原样抽出（按函数名 + 花括号配对截取，
 * parsePoolText 用标记切片——它含 "{" 字符串字面量，花括号计数会断）。
 * 涉及公网的数字一律不在这里断言；只测逻辑。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const tls = require("tls");

const dns = require("../dns");
const notify = require("../notify");
const probe = require("../probe");

const HTML_PATH = path.join(__dirname, "..", "renderer", "index.html");
const DESKTOP_PATH = path.join(__dirname, "..", "renderer", "desktop.js");

function hostArr(a) { return Array.from(a); }

/* ================= A. dns.js：B1 / B3 / B4 / B6 / B7 ================= */

function mockFetch(routes) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    for (const r of routes) {
      if (r.match(url, options)) return r.respond(url, options);
    }
    return { ok: false, status: 404, text: async () => "not found" };
  };
  impl.calls = calls;
  return impl;
}
function jsonResponse(obj, status) {
  return { ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) };
}

test("B1 buildPlan: 裸目标名能对上 FQDN 记录——update 路径不再永为 create", () => {
  const records = [
    { id: "1", type: "A", name: "yx.example.com", content: "1.1.1.1", ttl: 60 },
    { id: "2", type: "A", name: "ct.yx.example.com", content: "2.2.2.2", ttl: 60 },
  ];
  // 内容相同 → noop（旧代码：键对不上，全是 create）
  let plan = dns.buildPlan(records, [{ name: "yx", type: "A", content: "1.1.1.1", ttl: 60 }]);
  assert.equal(plan[0].action, "noop");
  assert.equal(plan[0].existing.id, "1");
  // 内容不同 → update
  plan = dns.buildPlan(records, [{ name: "yx", type: "A", content: "3.3.3.3", ttl: 60 }]);
  assert.equal(plan[0].action, "update");
  assert.equal(plan[0].existing.id, "1");
  // 分流名 ct.yx 同样对上
  plan = dns.buildPlan(records, [{ name: "ct.yx", type: "A", content: "2.2.2.2", ttl: 60 }]);
  assert.equal(plan[0].action, "noop");
  // 不存在的 → create
  plan = dns.buildPlan(records, [{ name: "cm.yx", type: "A", content: "4.4.4.4", ttl: 60 }]);
  assert.equal(plan[0].action, "create");
  // 反向：记录是裸名、目标是 FQDN，也对得上；大小写/末尾点不影响
  plan = dns.buildPlan(
    [{ id: "9", type: "A", name: "yx", content: "1.1.1.1", ttl: 60 }],
    [{ name: "YX.EXAMPLE.COM.", type: "A", content: "1.1.1.1", ttl: 60 }]
  );
  assert.equal(plan[0].action, "noop");
  // 前缀陷阱：yx2 不是 yx，不能误匹配
  plan = dns.buildPlan(records, [{ name: "yx2", type: "A", content: "1.1.1.1", ttl: 60 }]);
  assert.equal(plan[0].action, "create");
});

test("B1 cfListRecords: 不知道 zone 名时不带 name 参数查，客户端按归一化名过滤", async () => {
  const impl = mockFetch([
    {
      match: (u) => u.includes("type=A&"),
      respond: () => jsonResponse({ success: true, result: [
        { id: "a1", type: "A", name: "yx.example.com", content: "1.1.1.1", ttl: 60, proxied: false },
        { id: "a2", type: "A", name: "other.example.com", content: "9.9.9.9", ttl: 60, proxied: false },
      ] }, 200),
    },
    { match: (u) => u.includes("type=AAAA&"), respond: () => jsonResponse({ success: true, result: [] }, 200) },
  ]);
  const r = await dns.cfListRecords({ token: "tok", zoneId: "zone", recordName: "yx" }, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].name, "yx.example.com");
  assert.ok(impl.calls.every((c) => !c.url.includes("name=")), "裸名前缀绝不能出现在 name 查询参数里");
});

test("B1 cfListRecords: 知道 zone 名时用 FQDN 精确查", async () => {
  const impl = mockFetch([
    { match: () => true, respond: () => jsonResponse({ success: true, result: [] }, 200) },
  ]);
  const r = await dns.cfListRecords({ token: "tok", zoneId: "zone", recordName: "yx", zoneName: "example.com" }, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.ok(impl.calls[0].url.includes("name=yx.example.com"), impl.calls[0].url);
});

test("B3 recordTypeForIp/dnsTargetsFor: 按地址族选 A/AAAA，各推一个", () => {
  assert.equal(dns.recordTypeForIp("1.1.1.1"), "A");
  assert.equal(dns.recordTypeForIp("2001:db8::1"), "AAAA");
  assert.deepEqual(dns.dnsTargetsFor(["1.1.1.1"], "yx", false),
    [{ name: "yx", type: "A", content: "1.1.1.1", ttl: 60, proxied: false }]);
  assert.deepEqual(dns.dnsTargetsFor(["2001:db8::1"], "yx", true),
    [{ name: "yx", type: "AAAA", content: "2001:db8::1", ttl: 60, proxied: true }]);
  const both = dns.dnsTargetsFor(["1.1.1.1", "2001:db8::1"], "yx", false);
  assert.deepEqual(both.map((t) => t.type), ["A", "AAAA"]);
  assert.deepEqual(dns.dnsTargetsFor([], "yx", false), []);
  assert.deepEqual(dns.dnsTargetsFor(["2001:db8::2", "2001:db8::1"], "yx", false).map((t) => t.content), ["2001:db8::2"]);
});

test("B6 buildPlan: 比 ttl；同名同类型多条记录进 duplicates 预警", () => {
  const records = [{ id: "1", type: "A", name: "yx.example.com", content: "1.1.1.1", ttl: 60 }];
  // 内容相同但 ttl 不同 → update
  let plan = dns.buildPlan(records, [{ name: "yx", type: "A", content: "1.1.1.1", ttl: 300 }]);
  assert.equal(plan[0].action, "update");
  // ttl 相同 → noop；目标不带 ttl → 不比 ttl
  plan = dns.buildPlan(records, [{ name: "yx", type: "A", content: "1.1.1.1", ttl: 60 }]);
  assert.equal(plan[0].action, "noop");
  plan = dns.buildPlan(records, [{ name: "yx", type: "A", content: "1.1.1.1" }]);
  assert.equal(plan[0].action, "noop");
  // 两条同名同类型记录：第一条作 existing，第二条进 duplicates
  const dup = [
    { id: "1", type: "A", name: "yx.example.com", content: "1.1.1.1", ttl: 60 },
    { id: "2", type: "A", name: "yx.example.com", content: "2.2.2.2", ttl: 60 },
  ];
  plan = dns.buildPlan(dup, [{ name: "yx", type: "A", content: "3.3.3.3", ttl: 60 }]);
  assert.equal(plan[0].action, "update");
  assert.equal(plan[0].existing.id, "1");
  assert.equal(plan[0].duplicates.length, 1);
  assert.equal(plan[0].duplicates[0].id, "2");
});

test("B7 aliyunListRecords: 分页拉全量，>100 条的目标不再误判缺失", async () => {
  const mkRecs = (n, start) => Array.from({ length: n }, (_, i) => ({
    RecordId: String(start + i), Type: "A", RR: "yx", Value: "10.0.0." + ((start + i) % 250 + 1), TTL: 600,
  }));
  const impl = mockFetch([
    {
      match: (u) => u.includes("PageNumber=1"),
      respond: () => jsonResponse({ TotalCount: 150, DomainRecords: { Record: mkRecs(100, 0) } }, 200),
    },
    {
      match: (u) => u.includes("PageNumber=2"),
      respond: () => jsonResponse({ TotalCount: 150, DomainRecords: { Record: mkRecs(50, 100) } }, 200),
    },
  ]);
  const r = await dns.aliyunListRecords(
    { aliyunKey: "k", aliyunSecret: "s", aliyunDomain: "example.com", recordName: "yx" },
    { fetchImpl: impl }
  );
  assert.equal(r.ok, true);
  assert.equal(r.records.length, 150);
  assert.equal(impl.calls.length, 2);
});

/* B4：超时——信号感知的 mock（永远挂起，只在 abort 时拒绝），验证超时能打断等待 */
function hangingImpl() {
  return (url, options) => new Promise((resolve, reject) => {
    const sig = options && options.signal;
    if (sig) sig.addEventListener("abort", () => reject(new Error("aborted")));
  });
}

test("B4 dns fetchJson: 超时后拒绝，不永远挂起", async () => {
  await assert.rejects(
    dns._fetchJson("https://example.com/x", { timeoutMs: 50 }, hangingImpl()),
    /abort/
  );
});

test("B4 notify sendTelegram: 超时后返回 network-error，不永远挂起", async () => {
  const r = await notify.sendTelegram(
    { telegramBotToken: "t", telegramChatId: "123" }, "hi",
    { fetchImpl: hangingImpl(), timeoutMs: 50 }
  );
  assert.equal(r.ok, false);
  assert.ok(r.error.startsWith("network-error"), r.error);
});

/* ================= B8 probe.js：回退重计时 + 206 短分片校验 ================= */

const FIX = path.join(__dirname, "fixtures");
function httpResponse(status, statusText, headers, body) {
  const h = Object.keys(headers).map((k) => k + ": " + headers[k]).join("\r\n");
  return Buffer.concat([Buffer.from("HTTP/1.1 " + status + " " + statusText + "\r\n" + h + "\r\n\r\n"), Buffer.isBuffer(body) ? body : Buffer.from(body)]);
}
/* mode: "no-range"（Range 请求回 200 全量）或 "short-206"（206 只给一半字节） */
function startDownloadServer(mode) {
  /* 1.3.7：自签证书对改成运行时生成（openssl），仓库里不再放私钥 */
  const pair = require("./fixtures/tls").selfSignedPair();
  const server = tls.createServer({ key: pair.key, cert: pair.cert }, (sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const text = buf.toString("utf8");
      if (text.indexOf("\r\n\r\n") < 0) return;
      const head = text.slice(0, text.indexOf("\r\n\r\n"));
      const m = /^GET\s+(\S+)/.exec(head.split("\r\n")[0] || "");
      const url = m ? m[1] : "";
      if (!url.startsWith("/__down")) { sock.end(httpResponse(404, "Not Found", { "Content-Length": 0, Connection: "close" }, "")); return; }
      const total = parseInt((/bytes=(\d+)/.exec(url) || [])[1] || "1024", 10);
      const payload = Buffer.alloc(total, 0x61);
      const rangeMatch = /Range:\s*bytes=(\d+)-(\d+)/i.exec(head);
      if (rangeMatch && mode === "short-206") {
        const start = parseInt(rangeMatch[1], 10);
        const end = Math.min(parseInt(rangeMatch[2], 10), total - 1);
        const want = end - start + 1;
        const slice = payload.subarray(start, start + Math.floor(want / 2)); // 只给一半
        sock.end(httpResponse(206, "Partial Content", {
          "Content-Range": "bytes " + start + "-" + (start + slice.length - 1) + "/" + total,
          "Content-Length": slice.length, Connection: "close",
        }, slice));
        return;
      }
      if (rangeMatch && mode === "no-range") {
        sock.end(httpResponse(200, "OK", { "Content-Length": payload.length, Connection: "close" }, payload));
        return;
      }
      sock.end(httpResponse(200, "OK", { "Content-Length": payload.length, Connection: "close" }, payload));
    });
  });
  return server;
}

test("B8 downloadOnce: 服务器不支持 Range 时回退完整 GET，字节数对得上", async () => {
  const server = startDownloadServer("no-range");
  await new Promise((res) => server.listen(0, "127.0.0.1", res));
  try {
    const r = await probe.downloadOnce("127.0.0.1", { port: server.address().port, bytes: 102400, shards: 4, timeoutMs: 10000 });
    assert.equal(r.ok, true);
    assert.equal(r.bytes, 102400);
    // secs 由 probe.js 四舍五入到 2 位小数：本机回环 100 KB 常常 <5 ms，
    // 会合法地舍成 0.00（速度仍按未舍入的时长算，mbps 正常）。只要求测到了时长、速度为正。
    assert.ok(r.mbps > 0 && r.secs >= 0, JSON.stringify({ mbps: r.mbps, secs: r.secs }));
  } finally {
    await new Promise((res) => server.close(res));
  }
});

test("B8 downloadOnce: 206 短分片不按全量算 Mbps，回退后字节数仍完整", async () => {
  const server = startDownloadServer("short-206");
  await new Promise((res) => server.listen(0, "127.0.0.1", res));
  try {
    const r = await probe.downloadOnce("127.0.0.1", { port: server.address().port, bytes: 102400, shards: 4, timeoutMs: 10000 });
    assert.equal(r.ok, true);
    assert.equal(r.bytes, 102400); // 短分片被识别并回退，不是 51200
    // secs 由 probe.js 四舍五入到 2 位小数：本机回环 100 KB 常常 <5 ms，
    // 会合法地舍成 0.00（速度仍按未舍入的时长算，mbps 正常）。只要求测到了时长、速度为正。
    assert.ok(r.mbps > 0 && r.secs >= 0, JSON.stringify({ mbps: r.mbps, secs: r.secs }));
  } finally {
    await new Promise((res) => server.close(res));
  }
});

/* ================= B. 渲染器：v26/v27/v28 同步 ================= */

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];

function extractFunction(src, name) {
  const re = new RegExp("function " + name + "\\s*\\(");
  const m = re.exec(src);
  assert.ok(m, "function " + name + " not found in renderer");
  let i = src.indexOf("{", m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(m.index, j + 1);
    }
  }
  throw new Error("unbalanced braces for " + name);
}
function extractVar(src, name) {
  const re = new RegExp("var " + name + "\\s*=\\s*\\{");
  const m = re.exec(src);
  assert.ok(m, "var " + name + " not found in renderer");
  let i = src.indexOf("{", m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(m.index, j + 1);
    }
  }
  throw new Error("unbalanced braces for var " + name);
}
function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(a >= 0 && b > a, "block markers not found: " + startMarker);
  return src.slice(a, b);
}

function loadRenderer() {
  const elMap = {};
  const sandbox = {
    window: {},
    $: (id) => elMap[id] || null,
    __el: elMap,
    REGIONS: [{ code: "HK" }, { code: "JP" }, { code: "US" }],
    REGION_NAMES: {
      HK: "香港", JP: "日本", US: "美国", CN: "中国", SG: "新加坡", GB: "英国",
      DE: "德国", FR: "法国", KR: "韩国", TW: "台湾", AU: "澳大利亚",
      CA: "加拿大", NL: "荷兰", BR: "巴西", IN: "印度", AS: "美属萨摩亚",
    },
    pool: new Map(),
    srcOfIp: new Map(),
    srcStats: {
      ipdblib: { pool_count: 0, fetched: null, added: null, dup: null, invalid: null, status: null, updated: null },
      local: { pool_count: 0, fetched: null, added: null, dup: null, invalid: null, status: null, updated: null },
    },
    busyKey: null,
    srcNotice: null,
    pxBoard: null,
    pxSpeedCache: { board: null, map: {} },
    lineInfo: null,
    runs: [],
    sampleCount: 100,
    logs: [],
    log: function (msg, level) { sandbox.logs.push({ msg, level }); },
    toast: function () {},
    renderSources: function () { sandbox.srcRenders = (sandbox.srcRenders || 0) + 1; },
    renderRegions: function () {},
    esc: (s) => String(s),
    fetch: async () => { throw new Error("fetch stub not set"); },
    AbortController, TextEncoder, TextDecoder, // vm 沙箱默认没有这些宿主全局，补进来
    URL, /* 1.3.6 outboundUrlError 用 new URL 解析主机名 */
    setTimeout, clearTimeout, btoa, atob,
    console,
  };
  sandbox.window = sandbox.window;
  const pieces = [
    extractVar(rendererScript, "TAG2REGION"),
    extractVar(rendererScript, "CARRIER_TAG_INFO"),
    extractFunction(rendererScript, "carrierTagOf"),
    extractBlock(rendererScript, "/* 中文名 → 地区码", "function detectRegion(tag){"),
    extractFunction(rendererScript, "detectRegion"),
    extractFunction(rendererScript, "isIPv4"),
    extractFunction(rendererScript, "isIPv6"),
    extractFunction(rendererScript, "dnsTargetsFor"),
    extractFunction(rendererScript, "jsonPoolItems"),
    extractFunction(rendererScript, "lineRegionHint"),
    extractBlock(rendererScript, "/* 解析列表文本：纯 IP、IP:端口#地区、CIDR 段、中文名", "function expandCidr("),
    extractFunction(rendererScript, "expandCidr"),
    extractFunction(rendererScript, "expandCidrList"),
    extractFunction(rendererScript, "ipToInt"),
    extractFunction(rendererScript, "intToIp"),
    extractFunction(rendererScript, "addToPool"),
    extractFunction(rendererScript, "mergeEntries"),
    extractVar(rendererScript, "BADGE_STYLE"),
    extractFunction(rendererScript, "cardBadge"),
    "var SCORE_W_DEFAULT={jit:0.5, loss:8, dlCap:80};",
    "var webWeights=null; var webPortFilter=null;",
    extractFunction(rendererScript, "clampWeight"),
    extractFunction(rendererScript, "__yxDesktopKeepSettings"),
    extractFunction(rendererScript, "scoreWeights"),
    extractFunction(rendererScript, "setScoreWeights"),
    extractFunction(rendererScript, "setPortFilter"),
    extractFunction(rendererScript, "portFilterVal"),
    extractFunction(rendererScript, "jitterOf"),
    extractFunction(rendererScript, "lossOf"),
    extractFunction(rendererScript, "lossPct"),
    extractFunction(rendererScript, "parseAsn"),
    extractFunction(rendererScript, "pxSpeedOf"),
    extractFunction(rendererScript, "dlValueOf"),
    extractFunction(rendererScript, "scoreParts"),
    extractFunction(rendererScript, "scorePartsText"),
    extractFunction(rendererScript, "scoreOf"),
    extractFunction(rendererScript, "stackFromIp"),
    extractFunction(rendererScript, "stackOf"),
    extractFunction(rendererScript, "stackHtml"),
    extractFunction(rendererScript, "sleep"),
    extractFunction(rendererScript, "outboundUrlError"),
    extractFunction(rendererScript, "fetchWithTimeout"),
    extractFunction(rendererScript, "fetchWithRetry"),
    extractFunction(rendererScript, "fetchChain"),
    extractFunction(rendererScript, "ghMirror"),
    'var IPDB_BESTPROXY_COUNTRY_URL="https://raw.githubusercontent.com/ymyuuu/IPDB/main/BestProxy/bestproxy%26country.txt";',
    'var IPDB_PROXY_URL="https://raw.githubusercontent.com/ymyuuu/IPDB/main/proxy.txt";',
    'var IPDB_BESTCF_URL="https://raw.githubusercontent.com/ymyuuu/IPDB/main/bestcf.txt";',
    (function () {
      const m = rendererScript.match(/var IPDB_FILES = \[[\s\S]*?\n\];/);
      assert.ok(m, "var IPDB_FILES not found in renderer");
      return m[0];
    })(),
    extractFunction(rendererScript, "fetchIpdb"),
    extractFunction(rendererScript, "b64EncodeUtf8"),
    extractFunction(rendererScript, "b64DecodeUtf8"),
    extractFunction(rendererScript, "buildNodeLinks"),
    extractFunction(rendererScript, "expFieldOn"),
    extractFunction(rendererScript, "mbpsToMBs"),
    extractFunction(rendererScript, "composedRemark"),
    extractFunction(rendererScript, "csvCell"),
    /* 1.3.16：CSV 端口写法（separate / same） */
    extractFunction(rendererScript, "csvPortSameCol"),
    extractFunction(rendererScript, "exportText"),
  ];
  vm.createContext(sandbox);
  // 构建时依赖的桩：buildNodeLinks/composedRemark/exportText 的外部依赖
  sandbox.nodeRemark = (r) => r.ip;
  sandbox.countryCity = () => "香港";
  sandbox.carrierInfoOf = () => null;
  sandbox.resultAsn = () => null;
  sandbox.effCc = (r) => r.region || "";
  sandbox.regionName = (cc) => cc || "";
  sandbox.pxColoOf = () => "";
  sandbox.sourceLabelOf = () => "x";
  sandbox.exportKept = () => [];
  sandbox.commAgg = () => ({ count: 0, updated: null, status: null });
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

const R = loadRenderer();
function setBridge(keep) {
  R.window.__yxDesktopKeep = keep ? () => keep : undefined;
  R.window.__yxKeepFilter = undefined;
}
function rAvg(ip, avg, extra) {
  return Object.assign({ ip, region: "HK", ok: true, avg, samples: avg == null ? [] : [avg], att: 3, fail: 0 }, extra || {});
}

/* ---------- v27 解析器 ---------- */

test("v27 parsePoolText: JSON 整体（数组/对象）带地区与端口", () => {
  const r = R.parsePoolText('[{"ip":"1.1.1.1","country":"HK","port":8443},{"ip":"2.2.2.2","country":"日本"}]');
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].ip, "1.1.1.1");
  assert.equal(r.entries[0].region, "HK");
  assert.equal(r.entries[0].port, 8443);
  assert.equal(r.entries[1].region, "JP");
  assert.equal(r.entries[1].port, null);
  const single = R.parsePoolText('{"ip":"3.3.3.3","cc":"SG","port":2053}');
  assert.equal(single.entries[0].port, 2053);
  assert.equal(single.entries[0].region, "SG");
  const wrapped = R.parsePoolText('{"ips":["4.4.4.4#HK"]}');
  assert.equal(wrapped.entries[0].ip, "4.4.4.4");
  assert.equal(wrapped.entries[0].region, "HK");
});

test("v27 parsePoolText: JSONL + IP:端口#地区 + CIDR 带 tag", () => {
  const r = R.parsePoolText('{"ip":"1.1.1.1","country":"HK"}\n2.2.2.2:2053#日本\n3.0.0.0/30#SG\n4.4.4.4');
  assert.equal(r.entries.length, 3);
  assert.equal(r.entries[1].port, 2053);
  assert.equal(r.entries[1].region, "JP");
  assert.equal(r.cidrs.length, 1);
  assert.equal(r.cidrs[0].cidr, "3.0.0.0/30");
  assert.equal(r.cidrs[0].region, "SG");
  const expanded = R.expandCidrList(r.cidrs, 2);
  assert.equal(expanded.length, 2);
  assert.ok(expanded.every((e) => e.region === "SG"));
});

test("v27 parsePoolText: 中文名 / emoji 国旗提示；无效只计像 IP 的残段", () => {
  const r = R.parsePoolText("1.1.1.1 中国香港\n2.2.2.2 🇯🇵\n999.999.999.999\nhello 50ms");
  assert.equal(r.entries[0].region, "HK");
  assert.equal(r.entries[1].region, "JP");
  assert.equal(r.invalid, 1); // 只有 999.999.999.999 计无效，"50ms" 不算
});

test("v27 detectRegion: 复合写法优先于单名；国旗 emoji；城市码", () => {
  assert.equal(R.detectRegion("中国香港"), "HK"); // 不是 CN
  assert.equal(R.detectRegion("中国台湾"), "TW");
  assert.equal(R.detectRegion("美国"), "US");
  assert.equal(R.detectRegion("🇭🇰"), "HK");
  assert.equal(R.detectRegion("HKG"), "HK");
  assert.equal(R.flagEmojiToCode("🇯🇵"), "JP");
  assert.equal(R.lineRegionHint("xxx 中国香港 yyy"), "HK");
  assert.equal(R.lineRegionHint("1.1.1.1 🇺🇸"), "US");
});

test("v27 addToPool: 查重时合并端口与地区", () => {
  R.pool.clear(); R.srcOfIp.clear();
  let res = R.addToPool([{ ip: "1.1.1.1", region: null, port: null }], "local");
  assert.equal(res.added, 1);
  res = R.addToPool([{ ip: "1.1.1.1", region: "HK", port: 8443 }], "ipdblib");
  assert.equal(res.added, 0);
  assert.equal(res.dup, 1);
  assert.equal(R.pool.get("1.1.1.1").port, 8443);
  assert.equal(R.pool.get("1.1.1.1").region, "HK");
  R.pool.clear(); R.srcOfIp.clear();
});

/* ---------- v26 IPDB ---------- */

test("v26 IPDB: 三个 raw URL 常量 + fetchIpdb 部分失败记 partial", async () => {
  R.pool.clear(); R.srcOfIp.clear();
  R.srcStats.ipdblib = { pool_count: 0, fetched: null, added: null, dup: null, invalid: null, status: null, updated: null };
  R.busyKey = null;
  const bodies = {
    "bestproxy%26country.txt": "1.1.1.1#HK\n2.2.2.2\n",
    "proxy.txt": "3.3.3.3#JP\n",
  };
  R.fetch = async (url) => {
    for (const k of Object.keys(bodies)) {
      if (url.includes(k)) return { ok: true, text: async () => bodies[k] };
    }
    return { ok: false, status: 404, text: async () => "" }; // bestcf.txt 失败（raw + 镜像都失败）
  };
  R.fetchIpdb();
  await new Promise((res) => setTimeout(res, 6000)); // 失败文件重试 2 次 × 800ms × 2 跳
  assert.equal(R.srcStats.ipdblib.status, "partial");
  assert.equal(R.srcStats.ipdblib.added, 3);
  assert.equal(R.pool.size, 3);
  assert.equal(R.pool.get("1.1.1.1").region, "HK");
  assert.equal(R.pool.get("3.3.3.3").region, "JP");
  assert.equal(R.srcOfIp.get("1.1.1.1"), "ipdblib");
  R.pool.clear(); R.srcOfIp.clear();
});

test("v26/v28 fetchWithRetry: 失败两次后成功；fetchChain 走重试", async () => {
  let n = 0;
  R.fetch = async () => {
    n++;
    if (n < 3) throw new Error("boom");
    return { ok: true, text: async () => "ok-body" };
  };
  const t = await R.fetchWithRetry("https://example.com/x", 5000, 2, 10);
  assert.equal(t, "ok-body");
  assert.equal(n, 3);
});

/* ---------- v28 mergeEntries / cardBadge ---------- */

test("v28 mergeEntries: 空结果记 empty，不再误报 error", () => {
  R.pool.clear(); R.srcOfIp.clear();
  R.srcStats.local = { pool_count: 0, fetched: null, added: null, dup: null, invalid: null, status: null, updated: null };
  R.mergeEntries("local", "本地文件", [], 0);
  assert.equal(R.srcStats.local.status, "empty");
  assert.equal(R.cardBadge("local").text, "无新增");
  R.mergeEntries("local", "本地文件", [], 2);
  assert.equal(R.srcStats.local.status, "partial");
  assert.equal(R.cardBadge("local").text, "部分成功");
});

test("v28 scoreParts: 与 scoreOf 同一套算法；分项文案；权重可调且桥接优先", () => {
  setBridge(null);
  R.webWeights = null;
  const r = rAvg("1.1.1.1", 100, { samples: [90, 110], att: 3, fail: 1, dl: 50 });
  const p = R.scoreParts(r);
  assert.equal(p.total, R.scoreOf(r));
  assert.equal(p.total, 100 + 10 + 33 * 8 - 80);
  assert.equal(p.jitMs, 10);
  assert.equal(p.lossMs, 33 * 8);
  assert.equal(p.dlMs, 80);
  assert.ok(R.scorePartsText(r).includes("评分 294"));
  assert.ok(R.scorePartsText(r).includes("延迟 100"));
  // 改权重（无桥接 → webWeights）：jit 1 / loss 10 / dlCap 100
  R.setScoreWeights({ jit: 1, loss: 10, dlCap: 100 });
  assert.equal(R.scoreParts(r).total, 100 + 20 + 33 * 10 - 100);
  // 桥接有权重时桥接赢
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "", wJit: 0, wLoss: 0, wDlCap: 0 });
  assert.equal(R.scoreParts(r).total, 100);
  setBridge(null);
  R.webWeights = null;
});

test("v27 portFilterVal: 默认 443；setPortFilter(0)=不限；桥接优先", () => {
  setBridge(null);
  R.webPortFilter = null;
  assert.equal(R.portFilterVal(), 443);
  R.setPortFilter(0);
  assert.equal(R.portFilterVal(), 0);
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "", portFilter: 2053 });
  assert.equal(R.portFilterVal(), 2053);
  setBridge(null);
  R.webPortFilter = null;
});

test("v27 stack: 按地址族打标签；dual_stack 只在有证据时出现", () => {
  assert.equal(R.stackFromIp("1.1.1.1"), "ipv4_only");
  assert.equal(R.stackFromIp("2001:db8::1"), "ipv6_only");
  assert.equal(R.stackFromIp("not-an-ip"), null);
  assert.equal(R.stackOf({ ip: "1.1.1.1" }), "ipv4_only");
  assert.equal(R.stackOf({ ip: "1.1.1.1", stack: "dual_stack" }), "dual_stack");
  assert.ok(R.stackHtml({ ip: "1.1.1.1" }).includes("IPv4"));
  assert.ok(R.stackHtml({ ip: "2001:db8::1" }).includes("IPv6"));
  assert.ok(R.stackHtml({ ip: "1.1.1.1", stack: "dual_stack" }).includes("双栈"));
});

test("B3 renderer dnsTargetsFor: v4/v6 各推一个", () => {
  /* vm 沙箱对象与宿主原型不同：deepEqual 跨 realm 误判，先 JSON 归一化 */
  const norm = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(norm(R.dnsTargetsFor(["1.1.1.1"], "yx", false)),
    [{ name: "yx", type: "A", content: "1.1.1.1", ttl: 60, proxied: false }]);
  assert.deepEqual(norm(R.dnsTargetsFor(["2001:db8::1"], "yx", false)),
    [{ name: "yx", type: "AAAA", content: "2001:db8::1", ttl: 60, proxied: false }]);
  assert.deepEqual(norm(R.dnsTargetsFor(["1.1.1.1", "2001:db8::1"], "yx", false)).map((t) => t.type), ["A", "AAAA"]);
});

/* ---------- v28 buildNodeLinks / composedRemark / CSV ---------- */

function vmessTpl(obj) {
  return "vmess://" + R.b64EncodeUtf8(JSON.stringify(obj));
}

test("v28 buildNodeLinks: 成功返回 {links}；五种失败返回 {error} 具体原因", () => {
  const list = [{ ip: "1.1.1.1", region: "HK" }, { ip: "2.2.2.2", region: "JP" }];
  R.__el.expTemplate = { value: "" };
  let b = R.buildNodeLinks(list, 443);
  assert.ok(b.error.includes("还没粘贴节点模板"));
  R.__el.expTemplate = { value: "vmess://!!!notbase64!!!" };
  b = R.buildNodeLinks(list, 443);
  assert.ok(b.error.includes("vmess 模板解析失败"));
  R.__el.expTemplate = { value: vmessTpl([1, 2]) };
  b = R.buildNodeLinks(list, 443);
  assert.ok(b.error.includes("vmess 模板格式不对"));
  R.__el.expTemplate = { value: "https://example.com/x" };
  b = R.buildNodeLinks(list, 443);
  assert.ok(b.error.includes("模板格式不对"));
  R.__el.expTemplate = { value: "ss://abc@1.1.1.1:443#x" };
  b = R.buildNodeLinks(list, 443);
  assert.ok(b.error.includes("模板协议不支持"));
  // 成功：vless / trojan / vmess
  R.__el.expTemplate = { value: "vless://uuid@old.example.com:443?security=tls#old" };
  b = R.buildNodeLinks(list, 443);
  assert.equal(b.links.length, 2);
  assert.ok(b.links[0].startsWith("vless://uuid@1.1.1.1:443?security=tls#"));
  R.__el.expTemplate = { value: vmessTpl({ add: "old.example.com", port: "443", ps: "old", id: "uuid" }) };
  b = R.buildNodeLinks(list, 8443);
  assert.equal(b.links.length, 2);
  const decoded = JSON.parse(R.b64DecodeUtf8(b.links[0].slice(8)));
  assert.equal(decoded.add, "1.1.1.1");
  assert.equal(decoded.port, "8443");
  assert.equal(decoded.id, "uuid");
});

test("v28 composedRemark: 有逐 IP 速度不标线路；只有线路速度才标 (线路)", () => {
  R.__el["expF-speed"] = { checked: true };
  ["city", "line", "lat", "loss", "colo", "src"].forEach((k) => { R.__el["expF-" + k] = { checked: false }; });
  R.pxBoard = null;
  R.pxSpeedCache = { board: null, map: {} };
  R.lineInfo = { down: 50 };
  let remark = R.composedRemark({ ip: "1.1.1.1", avg: 100 });
  assert.ok(remark.includes("下载 6.25MB/s(线路)"), remark); // 只有线路速度
  R.pxBoard = { nodes: [{ ip: "1.1.1.1", speed_mbps: 80 }] };
  remark = R.composedRemark({ ip: "1.1.1.1", avg: 100 });
  assert.ok(remark.includes("下载 10MB/s"), remark);
  assert.ok(!remark.includes("(线路)"), remark);
  R.pxBoard = null;
  R.lineInfo = null;
});

test("v28 exportText CSV: 下载列走 dlValueOf + download_src 列标明来源", () => {
  R.__el.expMinDl = { value: "" };
  R.__el.expPort = { value: "443" };
  R.__el.expFormat = { value: "csv" };
  R.pxBoard = { nodes: [{ ip: "1.1.1.1", speed_mbps: 80 }] };
  R.pxSpeedCache = { board: null, map: {} };
  R.lineInfo = { down: 50 };
  R.exportKept = () => [
    { ip: "1.1.1.1", region: "HK", avg: 100, att: 3, fail: 0 },
    { ip: "2.2.2.2", region: "JP", avg: 120, att: 3, fail: 0, dl: 30 },
    { ip: "3.3.3.3", region: "SG", avg: 130, att: 3, fail: 0 },
  ];
  const ex = R.exportText();
  assert.ok(ex.text.startsWith("ip,port,region,region_name,city,latency_ms,tcp_ms,tls_ms,loss_pct,download_mbps,colo,source,asn,carrier,line,premium,download_src"));
  const rows = ex.text.split("\n").slice(1);
  assert.equal(rows.length, 3);
  assert.ok(rows[0].includes(",80,"), rows[0]);
  assert.ok(rows[0].endsWith(",board"), rows[0]); // 榜单实测
  assert.ok(rows[1].includes(",30,"), rows[1]);
  assert.ok(rows[1].endsWith(",line"), rows[1]); // 原生实测 r.dl，无榜单值 → line
  assert.ok(rows[2].includes(",50,"), rows[2]);
  assert.ok(rows[2].endsWith(",line"), rows[2]); // 只有线路速度
  R.pxBoard = null;
  R.lineInfo = null;
});

test("v28 renderer: 徽章跟随当前版本；社区 IPDB 源已换成 raw 列表", () => {
  assert.ok(rendererHtml.includes(VH.badge));
  /* 1.3.13：IPDB 官方优选 API 作为「优质 IP 库」的独立源接回来了（只取它的数据，见 BAT/SYNC 记录）；
     这条断言的本来意图是「IPDB 优选库卡片（ipdblib）不能再用旧社区 API」，所以只看那一块。 */
  const ipdbCard = rendererScript.slice(rendererScript.indexOf("var IPDB_FILES"), rendererScript.indexOf("function fetchIpdb"));
  assert.ok(!ipdbCard.includes("ipdb.api.030101.xyz"), "IPDB 优选库卡片仍必须走 raw 列表，不用旧 API");
  assert.ok(rendererHtml.includes("https://raw.githubusercontent.com/ymyuuu/IPDB/main/bestcf.txt"));
  assert.ok(rendererHtml.includes("https://raw.githubusercontent.com/ymyuuu/IPDB/main/BestProxy/bestproxy%26country.txt"));
});

/* ================= C. desktop.js：B2 / B3 / B5 / B9 / B10 ================= */

const desktopSrc = fs.readFileSync(DESKTOP_PATH, "utf8");
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

function makeEl(id) {
  return {
    id, value: "", checked: false, disabled: false,
    textContent: "", innerHTML: "", style: {},
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } },
    _listeners: {},
    addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
    removeEventListener() {},
    focus() {}, select() {}, setSelectionRange() {},
  };
}

/* 建一个 desktop.js 的虚拟机实例：DOM 桩 + 原生桥接桩 + 渲染器全局桩 */
function makeDesktopHarness(overrides) {
  const els = {};
  const calls = { setDesktopSettings: [], checkUpdate: [], dnsPreview: [], dnsPush: [], download: [] };
  const logs = [];
  const renderCalls = { ranking: 0, export: 0 };
  const o = overrides || {};
  const settingsFromMain = o.settingsFromMain || {};
  const NATIVE = {
    platform: "electron",
    getDesktopSettings: async () => ({ ...settingsFromMain }),
    setDesktopSettings: (ds) => { calls.setDesktopSettings.push(JSON.parse(JSON.stringify(ds))); },
    probe: async () => ({ ok: false }),
    download: async (ip) => {
      calls.download.push(ip);
      if (o.failDownloadIps && o.failDownloadIps.includes(ip)) return { ok: false, error: "x" };
      return { ok: true, mbps: 50 };
    },
    notifyTelegram: async () => ({ ok: true }),
    dnsList: async () => ({ ok: true, records: [] }),
    dnsPreview: async (cfg, targets) => {
      calls.dnsPreview.push({ cfg, targets });
      if (o.dnsPreview) return o.dnsPreview(cfg, targets);
      return { ok: true, records: [], plan: [] };
    },
    dnsPush: async () => ({ ok: true }),
    checkUpdate: async (url) => {
      calls.checkUpdate.push(url);
      if (o.checkUpdate) return o.checkUpdate(url);
      return { ok: false, error: "boom" };
    },
    downloadUpdate: async () => ({ ok: false }),
    readTextFile: async () => ({ ok: false, cancelled: true }),
    saveTextFile: async () => ({ ok: false }),
  };
  const pxSpeedMap = o.pxSpeedMap || {};
  const keptList = o.keptList || [{ ip: "1.1.1.1", avg: 100, att: 3, fail: 0, region: "HK", ok: true, samples: [100] }];
  const sandbox = {
    window: { youxuanNative: NATIVE },
    document: {
      getElementById: (id) => {
        if (!els[id]) els[id] = makeEl(id);
        return els[id];
      },
      querySelector: (sel) => {
        if (!els["qs:" + sel]) els["qs:" + sel] = makeEl("qs:" + sel);
        return els["qs:" + sel];
      },
      querySelectorAll: () => [],
      createElement: () => makeEl("dyn"),
    },
    setTimeout, clearTimeout,
    setInterval: () => 0, clearInterval: () => {},
    console,
    results: [],
    selectedRegions: new Set(["HK"]),
    pool: new Map(),
    runs: [],
    sampleCount: 100,
    lineInfo: o.lineInfo || null,
    logs,
    log: (msg, level) => { logs.push({ msg, level }); },
    toast: () => {},
    esc: (s) => String(s),
    fmtTime: () => "2026-12-04 00:00:00",
    copyText: async () => true,
    downloadTextFile: async () => "manual",
    keptResults: () => keptList,
    computeGroups: () => [{ kept: o.computeKept || keptList }],
    sortAlive: (list) => list.slice(),
    runningNow: () => false,
    runTest: () => {},
    renderRanking: () => { renderCalls.ranking++; },
    renderExport: () => { renderCalls.export++; },
    lossPct: (r) => (r && r.att > 0 ? Math.round((r.fail / r.att) * 100) : null),
    pxSpeedOf: (ip) => (Object.prototype.hasOwnProperty.call(pxSpeedMap, ip) ? pxSpeedMap[ip] : null),
  };
  sandbox.$ = (id) => sandbox.document.getElementById(id);
  sandbox.window = sandbox.window;
  // 渲染器里真实的 isIPv6 + dnsTargetsFor（抽函数，不测副本）
  const isIPv6Fn = extractFunction(rendererScript, "isIPv6");
  const dnsTargetsFn = extractFunction(rendererScript, "dnsTargetsFor");
  vm.createContext(sandbox);
  vm.runInContext(isIPv6Fn + "\n" + dnsTargetsFn, sandbox);
  vm.runInContext(desktopSrc, sandbox);
  const H = {
    sandbox, els, calls, logs, renderCalls, NATIVE,
    el: (id) => sandbox.document.getElementById(id),
    click: (id) => {
      const el = sandbox.document.getElementById(id);
      (el._listeners.click || []).forEach((fn) => fn.call(el));
    },
    ready: sleep(120),
  };
  return H;
}

test("B2 __yxKeepFilter: minDl 只认逐 IP 速度，lineInfo.down 兜底不再放行", async () => {
  const H = makeDesktopHarness({
    settingsFromMain: { minDl: 10, lossCap: 15 },
    pxSpeedMap: { "2.2.2.2": 50 },
    lineInfo: { down: 100 }, // 线路速度 100Mbps：旧代码 dlValueOf 会返回它，直接放行
  });
  await H.ready;
  const f = H.sandbox.window.__yxKeepFilter;
  assert.equal(typeof f, "function");
  // 没有逐 IP 速度的 IP：线路再快也不达标
  assert.equal(f({ ip: "1.1.1.1", att: 3, fail: 0 }), false);
  // 榜单有逐 IP 速度 50 → 达标
  assert.equal(f({ ip: "2.2.2.2", att: 3, fail: 0 }), true);
  // 原生实测 r.dl 达标
  assert.equal(f({ ip: "1.1.1.1", att: 3, fail: 0, dl: 20 }), true);
  // 原生实测 r.dl 不达标
  assert.equal(f({ ip: "1.1.1.1", att: 3, fail: 0, dl: 5 }), false);
  // 丢包上限仍生效
  assert.equal(f({ ip: "2.2.2.2", att: 3, fail: 3 }), false);
});

test("B3 desktop 预览：最快是 IPv6 就推 AAAA；v4+v6 各推一个", async () => {
  const H = makeDesktopHarness({
    keptList: [
      { ip: "2001:db8::1", avg: 90, att: 3, fail: 0, region: "HK", ok: true, samples: [90] },
      { ip: "1.1.1.1", avg: 100, att: 3, fail: 0, region: "HK", ok: true, samples: [100] },
    ],
    dnsPreview: async () => ({ ok: true, records: [], plan: [{ action: "create", target: { type: "AAAA", name: "yx", content: "2001:db8::1" }, existing: null }] }),
  });
  await H.ready;
  H.click("yxDnsPreview");
  await sleep(80);
  assert.equal(H.calls.dnsPreview.length, 1);
  /* vm 沙箱里的对象与宿主原型不同：deepStrictEqual 跨 realm 会误判，先 JSON 归一化 */
  const gotTargets = JSON.parse(JSON.stringify(H.calls.dnsPreview[0].targets));
  assert.deepEqual(gotTargets, [
    { name: "yx", type: "A", content: "1.1.1.1", ttl: 60, proxied: false },
    { name: "yx", type: "AAAA", content: "2001:db8::1", ttl: 60, proxied: false },
  ]);
});

test("B5 desktop 预览：失败后「立即推送」按 lastPlan 恢复，不再永久 disabled", async () => {
  let failNext = false;
  const H = makeDesktopHarness({
    dnsPreview: async () => {
      if (failNext) return { ok: false, error: "bad-token" };
      return { ok: true, records: [], plan: [{ action: "create", target: { type: "A", name: "yx", content: "1.1.1.1" }, existing: null }] };
    },
  });
  await H.ready;
  const btn = H.el("yxDnsPush");
  H.click("yxDnsPreview");
  await sleep(80);
  assert.equal(btn.disabled, false); // 成功预览且有写入 → 启用
  failNext = true;
  H.click("yxDnsPreview");
  await sleep(80);
  assert.equal(btn.disabled, false); // 预览失败 → 按 lastPlan（有写入）恢复启用，不是永久 disabled
});

test("B9 __yxDownloadStage: (a)先过保留过滤再测；(b)失败也计 done，测完才收尾", async () => {
  const items = [1, 2, 3, 4, 5, 6].map((i) => ({
    ip: "10.0.0." + i, avg: 100 + i, att: 3, fail: 0, region: "HK", ok: true, samples: [100 + i],
  }));
  const H = makeDesktopHarness({
    settingsFromMain: { minDl: 10, lossCap: 15 },
    pxSpeedMap: { "10.0.0.1": 20, "10.0.0.2": 20, "10.0.0.3": 20, "10.0.0.4": 20, "10.0.0.5": 20 },
    computeKept: items, // 10.0.0.6 没有逐 IP 速度 → 应被保留过滤筛掉，不测
    failDownloadIps: ["10.0.0.2", "10.0.0.4"], // 2 个失败
  });
  await H.ready;
  const before = H.renderCalls.ranking;
  await H.sandbox.window.__yxDownloadStage(new Map(), null);
  assert.deepEqual(hostArr(H.calls.download).sort(), ["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"]);
  assert.ok(!H.calls.download.includes("10.0.0.6"), "被保留过滤筛掉的 IP 不应测下载");
  assert.ok(H.renderCalls.ranking > before, "5 个全测完（done 计失败）后应触发收尾 renderRanking");
});

test("B10 runUpdateCheck: 检查失败不写 lastUpdateCheckAt；成功才写", async () => {
  // 失败路径：启动自动检查返回 ok:false → 不应保存 lastUpdateCheckAt
  const H1 = makeDesktopHarness({ checkUpdate: async () => ({ ok: false, error: "boom" }) });
  await H1.ready;
  await sleep(700); // 等 saveDS 的 200ms 防抖
  assert.ok(H1.calls.setDesktopSettings.every((ds) => !ds.lastUpdateCheckAt),
    "失败也写时间戳会压住 24 小时自动检查：" + JSON.stringify(H1.calls.setDesktopSettings));
  // 成功路径：返回 ok:true → 应保存时间戳
  const H2 = makeDesktopHarness({
    checkUpdate: async () => ({ ok: true, updateAvailable: false, currentVersion: "1.3.0", latestVersion: "1.3.0" }),
  });
  await H2.ready;
  await sleep(700);
  assert.ok(H2.calls.setDesktopSettings.some((ds) => ds.lastUpdateCheckAt > 0),
    "检查成功时要写时间戳");
});
