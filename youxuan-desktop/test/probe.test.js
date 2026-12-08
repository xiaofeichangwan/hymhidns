/**
 * test/probe.test.js — 原生探测模块的测试（node:test）
 *
 * 纯函数直接测；网络部分用本机回环服务器测（127.0.0.1 不走沙箱出口代理，
 * 所以结果真实可信）；沙箱出口 TCP/TLS 会被代理拦截，涉及公网 IP 的
 * 数字一律不在这里断言。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const tls = require("tls");
const fs = require("fs");
const path = require("path");

const probe = require("../probe");

/* ---------- 纯函数 ---------- */

test("median: 奇数/偶数/空", () => {
  assert.equal(probe.median([3, 1, 2]), 2);
  assert.equal(probe.median([10, 20]), 15);
  assert.equal(probe.median([7]), 7);
  assert.equal(probe.median([]), null);
});

test("clampInt: 越界与非法值", () => {
  assert.equal(probe.clampInt(5, 10, 1, 100), 5);
  assert.equal(probe.clampInt(500, 10, 1, 100), 100);
  assert.equal(probe.clampInt(-3, 10, 1, 100), 1);
  assert.equal(probe.clampInt("abc", 10, 1, 100), 10);
  assert.equal(probe.clampInt(undefined, 7, 1, 100), 7);
});

test("parseTrace: 解析 colo/loc/ip", () => {
  const t = probe.parseTrace("fl=1\nip=1.2.3.4\ncolo=HKG\nloc=CN\ntls=TLSv1.3\nhttp=http/2\n");
  assert.equal(t.colo, "HKG");
  assert.equal(t.loc, "CN");
  assert.equal(t.ip, "1.2.3.4");
  assert.equal(t.tls, "TLSv1.3");
  const empty = probe.parseTrace("garbage without equals");
  assert.equal(empty.colo, null);
  assert.equal(empty.loc, null);
});

test("parseHttpResponse: 状态行/头/体切分", () => {
  const r = probe.parseHttpResponse(Buffer.from("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-99/1000\r\nContent-Length: 100\r\n\r\n" + "x".repeat(100)));
  assert.equal(r.status, 206);
  assert.equal(r.headers["content-range"], "bytes 0-99/1000");
  assert.equal(r.body.length, 100);
  assert.equal(probe.parseHttpResponse(Buffer.from("not http at all")), null);
});

/* ---------- 本机服务器 ---------- */

const FIX = path.join(__dirname, "fixtures");
const TRACE_BODY = "fl=1\nip=127.0.0.1\ncolo=LOCAL\nloc=CN\ntls=TLSv1.3\nhttp=http/1.1\n";

function httpResponse(status, statusText, headers, body) {
  const h = Object.keys(headers).map((k) => k + ": " + headers[k]).join("\r\n");
  return Buffer.concat([Buffer.from("HTTP/1.1 " + status + " " + statusText + "\r\n" + h + "\r\n\r\n"), Buffer.isBuffer(body) ? body : Buffer.from(body)]);
}

let tcpPort;
let tlsPort;
let tcpServer;
let tlsServer;

test.before(async () => {
  tcpServer = net.createServer((sock) => { sock.on("data", () => {}); });
  await new Promise((res) => tcpServer.listen(0, "127.0.0.1", res));
  tcpPort = tcpServer.address().port;

  /* 1.3.7：自签证书对改成运行时生成（openssl），仓库里不再放私钥 */
  const pair = require("./fixtures/tls").selfSignedPair();
  tlsServer = tls.createServer({ key: pair.key, cert: pair.cert }, (sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      const text = buf.toString("utf8");
      if (text.indexOf("\r\n\r\n") < 0) return;
      const head = text.slice(0, text.indexOf("\r\n\r\n"));
      const firstLine = head.split("\r\n")[0] || "";
      const m = /^GET\s+(\S+)/.exec(firstLine);
      const url = m ? m[1] : "";
      if (url.startsWith("/cdn-cgi/trace")) {
        const body = Buffer.from(TRACE_BODY);
        sock.end(httpResponse(200, "OK", { "Content-Type": "text/plain", "Content-Length": body.length, Connection: "close" }, body));
        return;
      }
      if (url.startsWith("/__down429")) {
        /* P1-3：限流源——429 + 错误体，downloadFull 必须返回 ok:false/status:429，
           不能把错误体当测速字节算 Mbps */
        const body = Buffer.from("rate limited");
        sock.end(httpResponse(429, "Too Many Requests", { "Content-Length": body.length, Connection: "close" }, body));
        return;
      }
      if (url.startsWith("/__down")) {
        const bytesMatch = /bytes=(\d+)/.exec(url);
        const total = bytesMatch ? parseInt(bytesMatch[1], 10) : 1024;
        const rangeMatch = /Range:\s*bytes=(\d+)-(\d+)/i.exec(head);
        const payload = Buffer.alloc(total, 0x61); // 全是 'a'
        if (rangeMatch) {
          const start = parseInt(rangeMatch[1], 10);
          const end = Math.min(parseInt(rangeMatch[2], 10), total - 1);
          const slice = payload.subarray(start, end + 1);
          sock.end(httpResponse(206, "Partial Content", {
            "Content-Range": "bytes " + start + "-" + end + "/" + total,
            "Accept-Ranges": "bytes",
            "Content-Length": slice.length,
            Connection: "close",
          }, slice));
        } else {
          sock.end(httpResponse(200, "OK", {
            "Accept-Ranges": "bytes",
            "Content-Length": payload.length,
            Connection: "close",
          }, payload));
        }
        return;
      }
      const body = Buffer.from("not found");
      sock.end(httpResponse(404, "Not Found", { "Content-Length": body.length, Connection: "close" }, body));
    });
  });
  await new Promise((res) => tlsServer.listen(0, "127.0.0.1", res));
  tlsPort = tlsServer.address().port;
});

test.after(async () => {
  await new Promise((res) => tcpServer.close(res));
  await new Promise((res) => tlsServer.close(res));
});

test("tcpConnect: 本机监听端口能连上，耗时为数字", async () => {
  const ms = await probe.tcpConnect("127.0.0.1", tcpPort, 2000);
  assert.equal(typeof ms, "number");
  assert.ok(ms >= 0 && ms < 2000, "ms=" + ms);
});

test("tcpConnect: 未监听端口返回 null（不是抛错）", async () => {
  const ms = await probe.tcpConnect("127.0.0.1", 59998, 2000);
  assert.equal(ms, null);
});

test("tlsTrace: 本机 TLS 服务器能拿到 colo/loc 与分段耗时", async () => {
  const r = await probe.tlsTrace("127.0.0.1", tlsPort, 5000);
  assert.equal(r.ok, true);
  assert.equal(r.colo, "LOCAL");
  assert.equal(r.loc, "CN");
  assert.equal(r.status, 200);
  assert.equal(typeof r.ms, "number");
  assert.equal(typeof r.tcpMs, "number");
  assert.equal(typeof r.tlsMs, "number");
  assert.ok(r.ms >= r.tcpMs, "total >= tcp");
  assert.ok(r.tcpMs >= 0 && r.tlsMs >= 0);
});

test("tlsTrace: 未监听端口返回 ok:false", async () => {
  const r = await probe.tlsTrace("127.0.0.1", 59997, 2000);
  assert.equal(r.ok, false);
  assert.equal(typeof r.error, "string");
});

test("probeOnce: 本机 TLS 服务器一轮成功，ms 为中位数", async () => {
  const r = await probe.probeOnce("127.0.0.1", { port: tlsPort, timeoutMs: 5000, rounds: 1 });
  assert.equal(r.ok, true);
  assert.equal(typeof r.ms, "number");
  assert.equal(r.colo, "LOCAL");
});

test("probeOnce: 连续 3 轮取中位数", async () => {
  const r = await probe.probeOnce("127.0.0.1", { port: tlsPort, timeoutMs: 5000, rounds: 3 });
  assert.equal(r.ok, true);
  assert.equal(typeof r.ms, "number");
});

test("downloadOnce: Range 分片能拿到完整字节数与 Mbps", async () => {
  const r = await probe.downloadOnce("127.0.0.1", { port: tlsPort, bytes: 102400, shards: 4, timeoutMs: 10000 });
  assert.equal(r.ok, true);
  assert.equal(r.bytes, 102400);
  assert.ok(r.mbps > 0, "mbps=" + r.mbps);
  assert.ok(r.secs > 0);
});

test("downloadOnce: 单分片也能工作", async () => {
  const r = await probe.downloadOnce("127.0.0.1", { port: tlsPort, bytes: 10240, shards: 1, timeoutMs: 10000 });
  assert.equal(r.ok, true);
  assert.equal(r.bytes, 10240);
});

test("downloadFull: 完整流式 GET 回退能拿到字节数", async () => {
  const r = await probe.downloadFull("127.0.0.1", tlsPort, 20480, 10000);
  assert.equal(r.ok, true);
  assert.equal(r.bytes, 20480);
  assert.equal(r.status, 200);
});

test("downloadFull: 429 返回 ok:false 与 status:429（P1-3，不把错误体算成功）", async () => {
  const r = await probe.downloadFull("127.0.0.1", tlsPort, 1024, 10000,
    { host: "127.0.0.1", path: "/__down429?bytes=1024", url: "https://127.0.0.1/__down429?bytes=1024" });
  assert.equal(r.ok, false);
  assert.equal(r.status, 429);
  assert.equal(r.error, "http-429");
});

test("resolveHost: localhost 解析出 127.0.0.1", async (t) => {
  const r = await probe.resolveHost("localhost");
  if (!r.ok) {
    /* 少数沙箱（本仓的 Linux 容器就没有 /etc/hosts）压根解析不了 localhost：
       这是环境缺陷，不是代码问题（GitHub Actions 的 runner 和真实用户机器都有）。
       只有“完全解析不了”才跳过；解析出来但地址不对仍然算失败。 */
    t.skip("当前环境无法解析 localhost（缺 /etc/hosts）：" + r.error);
    return;
  }
  assert.ok(r.addresses.includes("127.0.0.1"), JSON.stringify(r.addresses));
});

/* 注意：沙箱的 DNS 会把任意域名都解析出地址（出口代理的 DNS 劫持，
   连 256.256.256.256 都返回 198.18.167.156），所以“解析失败”这条
   在沙箱里测不了；失败路径只靠代码走读，真实失败在用户电脑上才会出现。
   这里只测解析成功的形状。 */
test("resolveHost: 返回 {ok, addresses} 形状", async (t) => {
  const r = await probe.resolveHost("localhost");
  if (!r.ok) {
    t.skip("当前环境无法解析 localhost（缺 /etc/hosts）：" + r.error);
    return;
  }
  assert.ok(Array.isArray(r.addresses));
});
