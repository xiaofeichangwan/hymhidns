/**
 * probe.js — 桌面版原生探测（原创代码，无第三方依赖）
 *
 * 浏览器做不了的事，这里直接做：
 *  - 真实 TCP 建连延迟（net.Socket）
 *  - TLS 握手耗时 + /cdn-cgi/trace 追踪探测（tls.connect，解析 colo=/loc=）
 *  - 逐 IP 文件下载速度（HTTP Range 分片 GET，不支持 Range 时回退完整流式 GET）
 *  - 真实丢包率：失败的 TCP 尝试次数 / 总尝试次数（渲染器按首轮 1 次 + 精测 2 次累计）
 *  - WS 握手探测（wsProbe）：TCP 连候选 IP:443 → TLS（SNI=隧道域名）→ 发
 *    WS 升级请求（空 VLESS 头，不发真实 UUID）→ 按 101 / 源站 400 判定可用；
 *    502/521 是隧道问题（ok:null），不是 IP 问题。桌面版专属（浏览器做不了
 *    对裸 IP 的自定义 SNI 握手）。
 *
 * 注意：裸 IP 的证书与 IP 不匹配（证书是按域名签发的），所以探测用的 TLS
 * 连接必须用 rejectUnauthorized:false 才能完成握手。这只是测速通道，
 * 不传输任何敏感数据，也不代表“证书校验不重要”——不要把这个做法
 * 用到登录、支付等场景。SNI 与 Host 固定用 speed.cloudflare.com，
 * 这样 Cloudflare 边缘节点会把请求路由到测速/追踪端点；TCP 连接本身
 * 仍然打到目标 IP，测到的就是这个 IP 的边缘节点。
 * WS 探测不用 TRACE_HOST：SNI 与 Host 都用隧道域名（默认 aws.zupi.eu.cc），
 * 路径默认 /vless-argo——计划文档写的 /vless-ws 是 2026-11-26 就已死的
 * 2096 入口路径，现在活着的 Argo VLESS 路径是 /vless-argo（2026-12-04 纠正）。
 * N1（1.3.5/v31）：429（CF 限流）与 503/504（隧道/源站过载）改判 ok:null——
 * 它们说明的是“这次握手被限流/过载挡住”，不是“这个 IP 不可用”，批量记失败
 * 会误杀一批好 IP。口径：直接改判，不加“连续出现”条件（实现时定，见日志）；
 * ok:null 只表示“不计入 IP 失败”，不参与“可用”判定（qualLevel 里 wsOk===null
 * 走弱规则，见渲染器）。wsCode 只展示、不参与判定。
 */
"use strict";

const net = require("net");
const tls = require("tls");
const dns = require("dns");
const crypto = require("crypto");
const netroute = require("./netroute");
const config = require("./config");
const rotate = require("./source-rotate");

const TRACE_HOST = "speed.cloudflare.com";
const TRACE_PATH = "/cdn-cgi/trace";
const DOWNLOAD_PATH = "/__down";

/* WS 握手探测常量（阶段一第 1 项）：并发与间隔可调，Top 30 约 90 秒 */
const WS_DEFAULT_SNI = "aws.zupi.eu.cc";
const WS_DEFAULT_PATH = "/vless-argo";
const WS_DEFAULT_TIMEOUT_MS = 5000; /* 单个探测超时；从发起连接算起 */
const WS_PROBE_MAX_CONCURRENCY = 5; /* 并发上限（防 CF 对 WS 升级限速，计划里的经验值） */
const WS_PROBE_START_INTERVAL_MS = 3000; /* 每次探测启动间隔下限（同上） */
const WS_PROBE_TOP_N = 30; /* 只对保留名单前 N 个做 */

function median(nums) {
  if (!nums || !nums.length) return null;
  const s = nums.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function clampInt(v, def, min, max) {
  const n = Math.round(Number(v));
  if (!isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** 解析 /cdn-cgi/trace 的响应体（形如 "fl=...\ncolo=HKG\nloc=CN\n..."） */
function parseTrace(text) {
  const out = { colo: null, loc: null, ip: null, http: null, tls: null };
  if (typeof text !== "string") return out;
  text.split(/\r?\n/).forEach((line) => {
    const i = line.indexOf("=");
    if (i <= 0) return;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k === "colo") out.colo = v || null;
    else if (k === "loc") out.loc = v || null;
    else if (k === "ip") out.ip = v || null;
    else if (k === "http") out.http = v || null;
    else if (k === "tls") out.tls = v || null;
  });
  return out;
}

/** 把一次 HTTP 响应（可能分多次收到）切成 {status, headers, body} */
function parseHttpResponse(buf) {
  const text = buf.toString("utf8");
  const sep = text.indexOf("\r\n\r\n");
  if (sep < 0) return null;
  const head = text.slice(0, sep);
  const lines = head.split("\r\n");
  const m = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})/.exec(lines[0] || "");
  const headers = {};
  lines.slice(1).forEach((l) => {
    const i = l.indexOf(":");
    if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
  });
  return { status: m ? parseInt(m[1], 10) : null, headers, body: text.slice(sep + 4) };
}

/**
 * 一次 TCP 建连，返回耗时毫秒；超时 / 拒绝 / 其他错误返回 null。
 * deps.tcpConnect 可注入（测试用），默认用 net.Socket。
 */
function tcpConnect(host, port, timeoutMs, deps) {
  const connect = (deps && deps.tcpConnect) || defaultTcpConnect;
  return connect(host, port, timeoutMs);
}

function defaultTcpConnect(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const start = Date.now();
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch (e) { /* ignore */ }
      resolve(v);
    };
    const sock = new net.Socket();
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(Date.now() - start));
    sock.once("timeout", () => finish(null));
    sock.once("error", () => finish(null));
    try {
      sock.connect(port, host);
    } catch (e) {
      finish(null);
    }
  });
}

/**
 * 一次完整探测：TCP 建连 → TLS 握手 → GET /cdn-cgi/trace → 解析 colo/loc。
 * 成功（收到完整 HTTP 响应）返回 {ok:true, ms, tcpMs, tlsMs, colo, loc, status}；
 * 超时 / 建连失败 / 握手失败返回 {ok:false, error}。
 * ms 是从发起连接到收完响应体的总耗时；tcpMs 是建连耗时；tlsMs 是握手耗时。
 * deps.tlsConnect 可注入（测试用），默认走真实 TLS。
 */
function tlsTrace(ip, port, timeoutMs, deps) {
  const connectTls = (deps && deps.tlsConnect) || defaultTlsTrace;
  return connectTls(ip, port, timeoutMs);
}

function defaultTlsTrace(ip, port, timeoutMs) {
  return new Promise((resolve) => {
    const start = Date.now();
    let done = false;
    let tcpMs = null;
    let tlsMs = null;
    let sock = null;
    let tlsSock = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { if (tlsSock) tlsSock.destroy(); } catch (e) { /* ignore */ }
      try { if (sock) sock.destroy(); } catch (e) { /* ignore */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), timeoutMs);
    const clearTimer = () => clearTimeout(timer);
    const origFinish = finish;
    // 用包装过的 finish 统一清掉定时器
    const done2 = (v) => { clearTimer(); origFinish(v); };

    sock = new net.Socket();
    sock.setTimeout(timeoutMs);
    sock.once("timeout", () => done2({ ok: false, error: "tcp-timeout" }));
    sock.once("error", (e) => done2({ ok: false, error: "tcp-error:" + (e && e.code ? e.code : "unknown") }));
    sock.connect(port, ip, () => {
      tcpMs = Date.now() - start;
      tlsSock = tls.connect({
        socket: sock,
        servername: TRACE_HOST,
        rejectUnauthorized: false, // 见文件头注释：裸 IP 测速通道，不传输敏感数据
      });
      tlsSock.setTimeout(Math.max(500, timeoutMs - (Date.now() - start)));
      tlsSock.once("secureConnect", () => {
        tlsMs = Date.now() - start - (tcpMs || 0);
        const req =
          "GET " + TRACE_PATH + " HTTP/1.1\r\n" +
          "Host: " + TRACE_HOST + "\r\n" +
          "Connection: close\r\n" +
          "User-Agent: youxuan-desktop/1.0\r\n\r\n";
        let chunks = Buffer.alloc(0);
        tlsSock.on("data", (d) => { chunks = Buffer.concat([chunks, d]); });
        tlsSock.once("end", () => {
          const parsed = parseHttpResponse(chunks);
          if (!parsed) return done2({ ok: false, error: "bad-http-response" });
          const trace = parseTrace(parsed.body);
          done2({
            ok: true,
            ms: Date.now() - start,
            tcpMs,
            tlsMs,
            colo: trace.colo,
            loc: trace.loc,
            status: parsed.status,
          });
        });
        tlsSock.once("error", (e) => done2({ ok: false, error: "tls-error:" + (e && e.code ? e.code : "unknown") }));
        tlsSock.once("timeout", () => done2({ ok: false, error: "tls-timeout" }));
        try {
          tlsSock.write(req);
        } catch (e) {
          done2({ ok: false, error: "tls-write-error" });
        }
      });
      tlsSock.once("error", (e) => done2({ ok: false, error: "tls-error:" + (e && e.code ? e.code : "unknown") }));
    });
  });
}

/**
 * 渲染器 probeOnce 的原生实现：一次探测尝试。
 * opts: {port=443, timeoutMs=3000, rounds=1}
 * rounds>1 时做多次取中位数（调用方一般只传 1，首轮/精测各算一次尝试）。
 */
async function probeOnce(ip, opts, deps) {
  const o = opts || {};
  const port = clampInt(o.port, 443, 1, 65535);
  const timeoutMs = clampInt(o.timeoutMs, 3000, 100, 30000);
  const rounds = clampInt(o.rounds, 1, 1, 5);
  const samples = [];
  let last = null;
  let lastMeta = null;
  for (let i = 0; i < rounds; i++) {
    const r = await tlsTrace(ip, port, timeoutMs, deps);
    last = r;
    if (r.ok) {
      samples.push(r.ms);
      lastMeta = r;
    }
  }
  if (!samples.length) {
    return { ok: false, error: (last && last.error) || "unreachable" };
  }
  const med = median(samples);
  return {
    ok: true,
    ms: med,
    tcpMs: lastMeta ? lastMeta.tcpMs : null,
    tlsMs: lastMeta ? lastMeta.tlsMs : null,
    colo: lastMeta ? lastMeta.colo : null,
    loc: lastMeta ? lastMeta.loc : null,
  };
}

/**
 * 一次下载分片：对目标 IP 做一个 Range GET，返回收到的字节数。
 * 内部用：先 TCP 建连再 TLS（SNI/Host 均为 speed.cloudflare.com），
 * 收到 206 按 Range 计字节；不是 206 说明不支持 Range，返回 {rangeSupported:false}。
 */
function downloadShard(ip, port, bytes, rangeStart, rangeEnd, timeoutMs, source) {
  const src = source || { host: TRACE_HOST, path: DOWNLOAD_PATH + "?bytes=" + bytes, url: "https://" + TRACE_HOST + DOWNLOAD_PATH + "?bytes=" + bytes };
  return new Promise((resolve) => {
    const start = Date.now();
    let done = false;
    let sock = null;
    let tlsSock = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { if (tlsSock) tlsSock.destroy(); } catch (e) { /* ignore */ }
      try { if (sock) sock.destroy(); } catch (e) { /* ignore */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), timeoutMs);
    sock = new net.Socket();
    sock.setTimeout(timeoutMs);
    sock.once("timeout", () => { clearTimeout(timer); finish({ ok: false, error: "tcp-timeout" }); });
    sock.once("error", (e) => { clearTimeout(timer); finish({ ok: false, error: "tcp-error:" + (e && e.code ? e.code : "unknown") }); });
    sock.connect(port, ip, () => {
      tlsSock = tls.connect({
        socket: sock,
        servername: src.host,
        rejectUnauthorized: false, // 见文件头注释
      });
      tlsSock.setTimeout(Math.max(500, timeoutMs - (Date.now() - start)));
      tlsSock.once("secureConnect", () => {
        const req =
          "GET " + src.path + " HTTP/1.1\r\n" +
          "Host: " + src.host + "\r\n" +
          "Range: bytes=" + rangeStart + "-" + rangeEnd + "\r\n" +
          "Connection: close\r\n" +
          "User-Agent: youxuan-desktop/1.0\r\n\r\n";
        let headerDone = false;
        let headerBuf = Buffer.alloc(0);
        let received = 0;
        let rangeSupported = false;
        let status = null;
        tlsSock.on("data", (d) => {
          if (!headerDone) {
            headerBuf = Buffer.concat([headerBuf, d]);
            const idx = headerBuf.indexOf("\r\n\r\n");
            if (idx < 0) return;
            const parsed = parseHttpResponse(headerBuf);
            status = parsed ? parsed.status : null;
            rangeSupported = status === 206;
            // 头里可能已经带了一部分 body
            received += Math.max(0, headerBuf.length - (idx + 4));
            headerDone = true;
          } else {
            received += d.length;
          }
        });
        tlsSock.once("end", () => {
          clearTimeout(timer);
          finish({ ok: true, bytes: received, rangeSupported, status, ms: Date.now() - start });
        });
        tlsSock.once("error", (e) => { clearTimeout(timer); finish({ ok: false, error: "tls-error:" + (e && e.code ? e.code : "unknown") }); });
        tlsSock.once("timeout", () => { clearTimeout(timer); finish({ ok: false, error: "tls-timeout" }); });
        try {
          tlsSock.write(req);
        } catch (e) {
          clearTimeout(timer);
          finish({ ok: false, error: "tls-write-error" });
        }
      });
      tlsSock.once("error", (e) => { clearTimeout(timer); finish({ ok: false, error: "tls-error:" + (e && e.code ? e.code : "unknown") }); });
    });
  });
}

/** 完整流式 GET（Range 不支持时的回退）：返回收到的字节数 */
function downloadFull(ip, port, bytes, timeoutMs, source) {
  const src = source || { host: TRACE_HOST, path: DOWNLOAD_PATH + "?bytes=" + bytes, url: "https://" + TRACE_HOST + DOWNLOAD_PATH + "?bytes=" + bytes };
  return new Promise((resolve) => {
    const start = Date.now();
    let done = false;
    let sock = null;
    let tlsSock = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { if (tlsSock) tlsSock.destroy(); } catch (e) { /* ignore */ }
      try { if (sock) sock.destroy(); } catch (e) { /* ignore */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "timeout" }), timeoutMs);
    sock = new net.Socket();
    sock.setTimeout(timeoutMs);
    sock.once("timeout", () => { clearTimeout(timer); finish({ ok: false, error: "tcp-timeout" }); });
    sock.once("error", (e) => { clearTimeout(timer); finish({ ok: false, error: "tcp-error:" + (e && e.code ? e.code : "unknown") }); });
    sock.connect(port, ip, () => {
      tlsSock = tls.connect({
        socket: sock,
        servername: src.host,
        rejectUnauthorized: false, // 见文件头注释
      });
      tlsSock.setTimeout(Math.max(500, timeoutMs - (Date.now() - start)));
      tlsSock.once("secureConnect", () => {
        const req =
          "GET " + src.path + " HTTP/1.1\r\n" +
          "Host: " + src.host + "\r\n" +
          "Connection: close\r\n" +
          "User-Agent: youxuan-desktop/1.0\r\n\r\n";
        let headerDone = false;
        let headerBuf = Buffer.alloc(0);
        let received = 0;
        let status = null;
        tlsSock.on("data", (d) => {
          if (!headerDone) {
            headerBuf = Buffer.concat([headerBuf, d]);
            const idx = headerBuf.indexOf("\r\n\r\n");
            if (idx < 0) return;
            const parsed = parseHttpResponse(headerBuf);
            status = parsed ? parsed.status : null;
            received += Math.max(0, headerBuf.length - (idx + 4));
            headerDone = true;
          } else {
            received += d.length;
          }
        });
        tlsSock.once("end", () => {
          clearTimeout(timer);
          /* 非 2xx 不算成功：带回 status 让上层判断 429 轮换，别把错误体当测速字节算 Mbps */
          if (typeof status === "number" && (status < 200 || status >= 300)) {
            finish({ ok: false, status, error: "http-" + status });
            return;
          }
          finish({ ok: true, bytes: received, status, ms: Date.now() - start });
        });
        tlsSock.once("error", (e) => { clearTimeout(timer); finish({ ok: false, error: "tls-error:" + (e && e.code ? e.code : "unknown") }); });
        tlsSock.once("timeout", () => { clearTimeout(timer); finish({ ok: false, error: "tls-timeout" }); });
        try {
          tlsSock.write(req);
        } catch (e) {
          clearTimeout(timer);
          finish({ ok: false, error: "tls-write-error" });
        }
      });
      tlsSock.once("error", (e) => { clearTimeout(timer); finish({ ok: false, error: "tls-error:" + (e && e.code ? e.code : "unknown") }); });
    });
  });
}

/**
 * 逐 IP 下载测速：N 个 Range 分片并行拉，任何一片不是 206 就整体回退完整流式 GET。
 * opts: {port=443, bytes=5242880, shards=4, timeoutMs=15000, downloadUrls?, rotateOn429?, onLog?, deps?}
 *
 * 1.3.17（P1-4，借鉴 CFST-GUI v2.2.8「多测速地址 429 自动轮换」的想法，代码原创）：
 * 一个下载源返回 HTTP 429（CF 限流）时不重试同一个源，直接轮换到下一个源并立即
 * 重测当前 IP；单源 429 不中断整批。轮换日志通过 opts.onLog 回给渲染器。
 * 返回 {ok:true, mbps, bytes, secs, source, rotations}；失败返回 {ok:false, error, rotations}。
 * mbps 按收到字节数 / 总耗时算；慢启动不单独扣，耗时包含建连，数值偏保守。
 */
async function downloadOnce(ip, opts) {
  const o = opts || {};
  const port = clampInt(o.port, 443, 1, 65535);
  const bytes = clampInt(o.bytes, config.download.bytes || 5 * 1024 * 1024, 1024, 100 * 1024 * 1024);
  const shards = clampInt(o.shards, config.download.shards || 4, 1, 8);
  const timeoutMs = clampInt(o.timeoutMs, config.download.timeoutMs || 15000, 1000, 120000);
  const rotateOn429 = o.rotateOn429 !== false && config.download.rotateOn429 !== false;
  const onLog = typeof o.onLog === "function" ? o.onLog : () => {};
  const deps = o.deps || {};
  const shardFn = deps.downloadShard || downloadShard;
  const fullFn = deps.downloadFull || downloadFull;
  const sources = rotate.normalizeDownloadSources(o.downloadUrls || config.download.urls, bytes);
  const rotations = [];
  let last = null;

  async function attemptSource(src) {
    const start = Date.now();
    const shardSize = Math.ceil(bytes / shards);
    const jobs = [];
    for (let i = 0; i < shards; i++) {
      const s = i * shardSize;
      const e = Math.min(bytes - 1, (i + 1) * shardSize - 1);
      jobs.push(shardFn(ip, port, bytes, s, e, timeoutMs, src));
    }
    const results = await Promise.all(jobs);
    /* 429 是“源在限流”，不是这个 IP 的问题：整块源切走，别把分片失败算到 IP 头上 */
    const limited = results.find((r) => r && rotate.isRateLimited(r.status));
    if (limited) return { ok: false, status: 429, rateLimited: true, error: "rate-limited" };
    const allOk = results.every((r) => r.ok);
    const allRange = results.every((r) => r.rangeSupported);
    const total = results.reduce((s, r) => s + (r.ok ? r.bytes : 0), 0);
    /* B8：206 分片要校验字节数——收到的字节少于期望说明分片被截断，不能按全量算 Mbps；
       回退完整 GET 时重计时，secs 不再包含失败分片的时间 */
    if (allOk && allRange && total === bytes) {
      const secs = (Date.now() - start) / 1000;
      if (total <= 0 || secs <= 0) return { ok: false, error: "no-bytes" };
      return { ok: true, mbps: Math.round((total * 8 / secs / 1e6) * 100) / 100, bytes: total, secs: Math.round(secs * 100) / 100 };
    }
    // 任一片失败 / 不支持 Range / 字节数不对：回退完整流式 GET（重计时）
    const fbStart = Date.now();
    const fb = await fullFn(ip, port, bytes, timeoutMs, src);
    if (fb && rotate.isRateLimited(fb.status)) return { ok: false, status: 429, rateLimited: true, error: "rate-limited" };
    if (!fb.ok) return { ok: false, error: fb.error || "download-failed" };
    const secs = (Date.now() - fbStart) / 1000;
    if (fb.bytes <= 0 || secs <= 0) return { ok: false, error: "no-bytes" };
    return { ok: true, mbps: Math.round((fb.bytes * 8 / secs / 1e6) * 100) / 100, bytes: fb.bytes, secs: Math.round(secs * 100) / 100 };
  }

  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    const r = await attemptSource(src);
    if (r.ok) return Object.assign({}, r, { source: src.url, rotations: rotations.slice() });
    last = r;
    if (r.rateLimited && rotateOn429 && i + 1 < sources.length) {
      const msg = rotate.rotationMessage(src, sources[i + 1], 429);
      rotations.push(msg);
      onLog(msg);
      continue;
    }
    if (r.rateLimited) {
      const msg = "源 " + (src.label || src.host) + " 返回 HTTP 429（限流），没有更多可用下载源";
      rotations.push(msg);
      onLog(msg);
    }
    break;
  }
  return Object.assign({ ok: false, rotations: rotations.slice() }, last || { error: "no-download-source" });
}

/* ================= WS 握手探测（阶段一第 1 项，桌面版专属） ================= */

/** SNI 只接受单个域名（去空格，不含 /:?#@ 等）；非法就回默认 */
function sanitizeWsSni(v) {
  if (typeof v !== "string") return WS_DEFAULT_SNI;
  const s = v.trim();
  if (!s || s.length > 253 || /[\s/:?#@]/.test(s)) return WS_DEFAULT_SNI;
  return s;
}

/** 路径必须以 / 开头、不含空白（防请求头注入）；非法就回默认 */
function sanitizeWsPath(v) {
  if (typeof v !== "string") return WS_DEFAULT_PATH;
  const p = v.trim();
  if (!p.startsWith("/") || p.length > 512 || /[\s\r\n]/.test(p)) return WS_DEFAULT_PATH;
  return p;
}

/**
 * 拼 WS 升级请求：GET <path>，Host/Upgrade/Connection/Sec-WebSocket-Key/
 * Sec-WebSocket-Version。只发空 VLESS 头——不带任何 UUID、不带 VLESS 头，
 * 所以零泄露风险；Sec-WebSocket-Key 是随机 16 字节 base64。
 */
function buildWsHandshakeRequest(sni, path) {
  const key = crypto.randomBytes(16).toString("base64");
  const request =
    "GET " + path + " HTTP/1.1\r\n" +
    "Host: " + sni + "\r\n" +
    "Upgrade: websocket\r\n" +
    "Connection: Upgrade\r\n" +
    "Sec-WebSocket-Key: " + key + "\r\n" +
    "Sec-WebSocket-Version: 13\r\n\r\n";
  return { request, key };
}

/**
 * 按状态码 + CF-Ray 判定（计划 §三/阶段一第 1 项 + §五.2）：
 *  101 → 可用；400 → 到了源站，可用；404 且有 CF-Ray → 到了源站（只是路径
 *  不对），可用；502/521 → 隧道问题，ok:null（调用方绝不能计入 IP 失败）；
 *  N1（1.3.5/v31）：429 → CF 限流，ok:null（code rate-limited）；503/504 →
 *  隧道/源站过载，ok:null（与 502/521 同族，code tunnel-error）。口径：直接改判，
 *  不加“连续出现/多 Colo 复现”条件——429/503/504 说的是“这次握手被挡住”，
 *  不是“这个 IP 不可用”；ok:null 只表示不计入失败，不参与“可用”判定。
 *  1034 → Edge IP Restricted；403 → 禁止；其他状态 → ok:false，code 带状态码。
 *  404 但没有 CF-Ray：没证据到了源站，按不可用记（code ws-404-no-ray）。
 */
function classifyWsResponse(status, headers) {
  const h = headers || {};
  const cfRay = h["cf-ray"] || null;
  if (status === 101) return { ok: true, code: "ws-101", status, cfRay };
  if (status === 400) return { ok: true, code: "ws-400-origin", status, cfRay };
  if (status === 404) {
    if (cfRay) return { ok: true, code: "ws-404-origin", status, cfRay };
    return { ok: false, code: "ws-404-no-ray", status, cfRay };
  }
  if (status === 429) return { ok: null, code: "rate-limited", status, cfRay };
  if (status === 502 || status === 521 || status === 503 || status === 504) return { ok: null, code: "tunnel-error", status, cfRay };
  if (status === 1034) return { ok: false, code: "edge-restricted", status, cfRay };
  if (status === 403) return { ok: false, code: "forbidden", status, cfRay };
  return { ok: false, code: "http-" + (status == null ? "none" : status), status, cfRay };
}

/**
 * 默认 WS 传输：TCP 连 ip:port → TLS（servername=sni，rejectUnauthorized:false，
 * 见文件头注释）→ 写升级请求 → 读到响应头（\r\n\r\n）就立刻判定并关闭，
 * 不等 body。成功 resolve {status, headers, request}；
 * 失败 reject 一个 message 就是错误码的 Error（"timeout" / "tcp-error:…" /
 * "tcp-timeout" / "tls-error:…" / "tls-timeout" / "bad-http-response" 等）。
 */
function defaultWsTransport(ip, port, o) {
  return new Promise((resolve, reject) => {
    const timeoutMs = o.timeoutMs;
    const start = Date.now();
    let done = false;
    let sock = null;
    let tlsSock = null;
    const cleanup = () => {
      try { if (tlsSock) tlsSock.destroy(); } catch (e) { /* ignore */ }
      try { if (sock) sock.destroy(); } catch (e) { /* ignore */ }
    };
    const fail = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanup();
      reject(new Error(code));
    };
    const succeed = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cleanup();
      resolve(v);
    };
    const timer = setTimeout(() => fail("timeout"), timeoutMs);
    sock = new net.Socket();
    sock.setTimeout(timeoutMs);
    sock.once("timeout", () => fail("tcp-timeout"));
    sock.once("error", (e) => fail("tcp-error:" + (e && e.code ? e.code : "unknown")));
    sock.connect(port, ip, () => {
      tlsSock = tls.connect({
        socket: sock,
        servername: o.sni,
        rejectUnauthorized: false, // 见文件头注释：裸 IP 测速通道，不传输敏感数据
      });
      tlsSock.setTimeout(Math.max(500, timeoutMs - (Date.now() - start)));
      tlsSock.once("secureConnect", () => {
        let buf = Buffer.alloc(0);
        tlsSock.on("data", (d) => {
          buf = Buffer.concat([buf, d]);
          if (buf.indexOf("\r\n\r\n") < 0) return;
          const parsed = parseHttpResponse(buf);
          if (!parsed || parsed.status == null) return fail("bad-http-response");
          succeed({ status: parsed.status, headers: parsed.headers, request: o.request });
        });
        /* 对方直接关连接又没给响应头：不等到超时，直接按连接关闭失败 */
        tlsSock.once("end", () => fail("connection-closed"));
        tlsSock.once("error", (e) => fail("tls-error:" + (e && e.code ? e.code : "unknown")));
        tlsSock.once("timeout", () => fail("tls-timeout"));
        try {
          tlsSock.write(o.request);
        } catch (e) {
          fail("tls-write-error");
        }
      });
      tlsSock.once("error", (e) => fail("tls-error:" + (e && e.code ? e.code : "unknown")));
    });
  });
}

/**
 * 一次 WS 握手探测：TCP 连 ip:port（默认 443）→ TLS（SNI=opts.sni）→
 * 发 WS 升级请求（空 VLESS 头）→ 读响应头后判定。
 * opts: {sni=aws.zupi.eu.cc, path=/vless-argo, port=443, timeoutMs=5000}
 * 返回 {ok, code, ms, status, cfRay}：ok=true 可用、ok=null 隧道问题、
 * ok=false 不可用；ms 从发起连接算起。
 * deps.wsTransport 可注入（测试用），签名 (ip, port, {sni, path, request, key,
 * timeoutMs}) => Promise<{status, headers}>；默认走真实传输。
 */
async function wsProbe(ip, opts, deps) {
  const o = opts || {};
  const port = clampInt(o.port, 443, 1, 65535);
  const timeoutMs = clampInt(o.timeoutMs, WS_DEFAULT_TIMEOUT_MS, 100, 60000);
  const sni = sanitizeWsSni(o.sni);
  const path = sanitizeWsPath(o.path);
  const start = Date.now();
  const { request, key } = buildWsHandshakeRequest(sni, path);
  const transport = (deps && deps.wsTransport) || defaultWsTransport;
  let res;
  try {
    res = await transport(ip, port, { sni, path, request, key, timeoutMs });
  } catch (e) {
    const code = (e && typeof e.code === "string" && e.code) ||
      (e && typeof e.message === "string" && e.message) || "unknown-error";
    return { ok: false, code, ms: Date.now() - start, status: null, cfRay: null };
  }
  const ms = Date.now() - start;
  const c = classifyWsResponse(res && res.status, res && res.headers);
  return { ok: c.ok, code: c.code, ms, status: c.status, cfRay: c.cfRay };
}

function wsSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ================= 1.3.18：自定义 SNI / Host / path 探测 + CF-Ray 404 语义 =================
   这是 WS 探针的轻量邻居：不需要节点凭据，只做一次普通 HTTPS GET（TLS SNI = host，
   HTTP Host = host，路径可自定义），看响应头里有没有 CF-Ray。

   **证据口径（钉死）**：这一项只是「附加证据」，任何输出路径都不得单独产出「真 CF」
   标签。真 CF 只认官方 ips-v4 段内或 AS209242（+ WS 探针）。CF-Ray 404 的语义也很窄：
   「请求确实到了带 CF-Ray 的边缘，只是这个路径 404」——反代 IP 同样可能返回 CF-Ray，
   所以它不能证明这个 IP 自己就是 CF 官方段内地址。 */
const SNI_DEFAULT_HOST = "cloudflare.com";
const SNI_DEFAULT_PATH = "/";
const SNI_DEFAULT_TIMEOUT_MS = 5000;

/** 域名收敛：只留主机名允许字符；非法就退回默认 host */
function sanitizeSniHost(v) {
  if (typeof v !== "string") return SNI_DEFAULT_HOST;
  const s = v.trim().toLowerCase();
  if (!s || s.length > 253 || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(s) || s.indexOf("..") >= 0) return SNI_DEFAULT_HOST;
  return s;
}

/** 普通 GET 请求（不带 Upgrade，不发任何凭据） */
function buildSniRequest(host, path) {
  return "GET " + path + " HTTP/1.1\r\n" +
    "Host: " + host + "\r\n" +
    "Connection: close\r\n" +
    "User-Agent: youxuan-desktop/1.0\r\n\r\n";
}

/**
 * 响应头判定（纯函数，可单测）。
 *   cf-ray 存在 → 到了带 CF-Ray 的边缘（code cf-ray）；404 + cf-ray → cf-404-ray；
 *   1034 → edge-restricted；403 → forbidden；其余 → http-<status>（无 CF-Ray）。
 * 返回 {ok, code, status, cfRay, server, verdict, note}；verdict 只描述证据，不做真 CF 判定。
 */
function classifySniResponse(status, headers) {
  const h = headers || {};
  const cfRay = h["cf-ray"] || null;
  const server = h["server"] || "";
  const base = { status: status == null ? null : status, cfRay, server };
  if (cfRay) {
    if (status === 404) {
      return { ...base, ok: true, code: "cf-404-ray", verdict: "cf-edge-404",
        note: "404 且带 CF-Ray：请求到了带 CF-Ray 的边缘，只是这个路径不存在；反代也可能带 CF-Ray，不能单独当真 CF" };
    }
    return { ...base, ok: true, code: "cf-ray", verdict: "cf-edge",
      note: "响应带 CF-Ray：请求经过了一个 CF 边缘；这只是附加证据，真 CF 仍只认官方段或 AS209242" };
  }
  if (status === 1034) return { ...base, ok: false, code: "edge-restricted", verdict: "edge-restricted", note: "1034：Edge IP Restricted" };
  if (status === 403) return { ...base, ok: false, code: "forbidden", verdict: "forbidden", note: "403：被拒绝" };
  return { ...base, ok: false, code: "http-" + (status == null ? "none" : status), verdict: "no-cf-ray",
    note: "没有 CF-Ray：不能证明请求经过 Cloudflare" };
}

/**
 * 一次自定义 SNI / Host / path 探测：TCP 连 ip:port → TLS（SNI=host）→
 * GET path → 读响应头即判定。
 * opts: {host=cloudflare.com, path=/, port=443, timeoutMs=5000}
 * 返回 {ok, code, status, cfRay, server, ms, host, path, verdict, note, evidence:"additional"}
 * deps.wsTransport 可注入（与 wsProbe 同一注入点，测试不需要真网络）。
 */
async function sniProbe(ip, opts, deps) {
  const o = opts || {};
  const port = clampInt(o.port, 443, 1, 65535);
  const timeoutMs = clampInt(o.timeoutMs, SNI_DEFAULT_TIMEOUT_MS, 100, 30000);
  const host = sanitizeSniHost(o.host);
  const p = sanitizeWsPath(o.path);
  const start = Date.now();
  const request = buildSniRequest(host, p);
  const transport = (deps && deps.wsTransport) || defaultWsTransport;
  let res;
  try {
    res = await transport(ip, port, { sni: host, path: p, request, key: null, timeoutMs });
  } catch (e) {
    const code = (e && typeof e.code === "string" && e.code) ||
      (e && typeof e.message === "string" && e.message) || "unknown-error";
    return { ok: false, code, status: null, cfRay: null, server: "", ms: Date.now() - start, host, path: p, verdict: "error",
      note: "探测失败，不能据此判断该 IP 是否 CF", evidence: "additional" };
  }
  const ms = Date.now() - start;
  const c = classifySniResponse(res && res.status, res && res.headers);
  return { ...c, ms, host, path: p, evidence: "additional" };
}

/**
 * 批量 WS 握手探测：对 ips 逐个做 wsProbe。
 * opts 除 wsProbe 的字段外还可传 {concurrency, startIntervalMs}（只供测试调小；
 * 默认并发 WS_PROBE_MAX_CONCURRENCY=5、启动间隔 WS_PROBE_START_INTERVAL_MS=3000ms）。
 * 启动间隔用串行 gate 保证：任意两次探测的启动时间差 ≥ 间隔；并发上限用
 * worker 数保证。单个超时/失败不拖住整批（每项 catch 后记 probe-error）。
 * 返回与输入同序的 [{ip, ok, code, ms, status, cfRay}]。
 */
async function wsProbeBatch(ips, opts, deps) {
  const o = opts || {};
  const list = (Array.isArray(ips) ? ips : []).filter((ip) => typeof ip === "string" && ip);
  const concurrency = clampInt(o.concurrency, WS_PROBE_MAX_CONCURRENCY, 1, 10);
  const startIntervalMs = clampInt(o.startIntervalMs, WS_PROBE_START_INTERVAL_MS, 0, 60000);
  const results = new Array(list.length);
  let nextIdx = 0;
  let lastStart = 0;
  let gate = Promise.resolve();
  /* 串行 gate：每次启动前等到“距上次启动 ≥ 间隔”再放行 */
  const takeStartSlot = () => {
    const p = gate.then(async () => {
      const wait = lastStart + startIntervalMs - Date.now();
      if (wait > 0) await wsSleep(wait);
      lastStart = Date.now();
    });
    gate = p.catch(() => {});
    return p;
  };
  async function worker() {
    for (;;) {
      const i = nextIdx++;
      if (i >= list.length) return;
      await takeStartSlot();
      let r;
      try {
        r = await wsProbe(list[i], o, deps);
      } catch (e) {
        r = { ok: false, code: "probe-error", ms: 0, status: null, cfRay: null };
      }
      results[i] = { ip: list[i], ok: r.ok, code: r.code, ms: r.ms, status: r.status, cfRay: r.cfRay };
    }
  }
  const workers = [];
  for (let w = 0; w < Math.min(concurrency, list.length); w++) workers.push(worker());
  await Promise.all(workers);
  return results;
}

/** 域名解析（系统 DNS）：输入源里出现域名时用 */
function resolveHost(host) {
  return dns.promises.lookup(host, { all: true, verbatim: true }).then(
    (addrs) => ({ ok: true, addresses: addrs.map((a) => a.address) }),
    (e) => ({ ok: false, error: (e && e.code ? e.code : "dns-error") })
  );
}

module.exports = {
  median,
  clampInt,
  parseTrace,
  parseHttpResponse,
  tcpConnect,
  tlsTrace,
  probeOnce,
  downloadOnce,
  downloadShard,
  downloadFull,
  resolveHost,
  /* 去程路由追踪（原生 traceroute / nexttrace，见 netroute.js） */
  traceRoute: netroute.traceRoute,
  parseRouteTrace: netroute.parseHopLines,
  parseNexttrace: netroute.parseNexttrace,
  /* WS 握手探测（阶段一第 1 项） */
  wsProbe,
  wsProbeBatch,
  sniProbe,
  classifySniResponse,
  buildSniRequest,
  sanitizeSniHost,
  SNI_DEFAULT_HOST,
  SNI_DEFAULT_PATH,
  classifyWsResponse,
  buildWsHandshakeRequest,
  defaultWsTransport,
  WS_DEFAULT_SNI,
  WS_DEFAULT_PATH,
  WS_DEFAULT_TIMEOUT_MS,
  WS_PROBE_MAX_CONCURRENCY,
  WS_PROBE_START_INTERVAL_MS,
  WS_PROBE_TOP_N,
  TRACE_HOST,
  TRACE_PATH,
};
