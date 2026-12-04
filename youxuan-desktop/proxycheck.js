/**
 * proxycheck.js — 桌面版代理识别检测（原创代码，无第三方依赖）
 *
 * 检测逻辑只在这里，不进 probe.js（probe.js 是逐 IP 测速通道），也不进
 * main.js（main.js 只做 IPC 转发）。与 probe.js 同款模式：纯函数 + deps
 * 注入，方便 node --test 单测。
 *
 * 机制（设计文档 hidden_files/2026-12-04-proxy-indicator-design.md §一/§二）：
 *  - 信号 A：session.resolveProxy('https://speed.cloudflare.com/')，PAC 风格
 *    fallback 列表，分号分隔；第一项 DIRECT → 无系统代理，否则代理开。
 *    TUN 模式下返回 DIRECT（只是“没有系统代理配置”，不代表没代理），
 *    所以 TUN 必须靠信号 B 抓。
 *  - 信号 B：主进程 net.fetch（Chromium 网络栈，走系统代理）拉
 *    https://www.cloudflare.com/cdn-cgi/trace 的 ip=，比对直连基线；
 *    https://speed.cloudflare.com/meta 只做可选 ASN 补充，失败静默回退
 *    trace-only。检测请求绝不能走 Node 原生 socket，否则系统代理模式下
 *    测到的仍是直连出口 IP，信号 B 会假阴性。
 *  - 信号 C：os.networkInterfaces() 找疑似 TUN 虚拟网卡，只放详情页做
 *    一行提示，不参与判定（网卡名不统一、残留网卡会假阳性）。
 *
 * 判定偏向“代理在线”一侧：误报只花用户一次点击，漏报会让他白跑一轮
 * 甚至测错线路。判定表见设计 §三.1；首次运行基线为空时绝不默认本地
 * 在线（未确认态），首次实测 IP 绝不自动进基线。
 */
"use strict";

const TRACE_URL = "https://www.cloudflare.com/cdn-cgi/trace";
const META_URL = "https://speed.cloudflare.com/meta";
const PROXY_TARGET_URL = "https://speed.cloudflare.com/";
const CHECK_TIMEOUT_MS = 5000; /* 单次检测超时（trace 很小，正常 <1 秒） */
/* 1.3.5（Lei 实测徽章卡死）：整段硬超时 10 秒——forceReloadProxyConfig / resolveProxy /
   traceRes.text() 任一挂住也不让 IPC 承诺永不结算，超时返回 state:"error" 而不是挂住。
   deps.hardTimeoutMs 可注入（测试用）。 */
const CHECK_HARD_TIMEOUT_MS = 10000;
const RELOAD_TIMEOUT_MS = 5000; /* forceReloadProxyConfig 单步超时 */
const RESOLVE_TIMEOUT_MS = 5000; /* resolveProxy 单步超时 */
const READ_TIMEOUT_MS = 5000; /* traceRes.text() / metaRes.json() 单步超时 */
const TIMEOUT = { __yxTimeout: true }; /* withTimeout 的超时哨兵（调用方用 === 比较） */

/* 带硬超时的 await：被等的承诺永不结算时也照常返回 TIMEOUT 哨兵（不抛）。
   只靠 AbortController 不够——Electron net.fetch 可能忽略 signal，fetch 能挂到 OS TCP 超时。 */
function withTimeout(p, ms) {
  var timer;
  var timeoutP = new Promise(function (resolve) { timer = setTimeout(function () { resolve(TIMEOUT); }, ms); });
  return Promise.race([Promise.resolve(p), timeoutP]).then(
    function (v) { clearTimeout(timer); return v; },
    function (e) { clearTimeout(timer); throw e; }
  );
}
const REG_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
const BASELINE_MAX = 20; /* ips / knownProxyIps 各最多 20 条，超了淘汰最旧的 */
const TUN_NAME_RE = /(tun|tap|wintun|wireguard|\bwg\d*\b|clash|sing-?box|tun2socks|nekoray)/i;

/* 运营商 ASN → 建议 label（设计 §三.2；只做确认弹窗/输入框的默认建议，不参与自动放行） */
const CARRIER_ASN_LABELS = {
  unicom: { asns: [4837, 10099, 17621, 17816, 9929], label: "联通" },
  telecom: { asns: [4134, 4809, 23764, 4812], label: "电信" },
  mobile: { asns: [9808, 58453, 56040, 58807], label: "移动" },
};

function suggestLabel(asn) {
  const n = Number(asn);
  if (!isFinite(n)) return "";
  const keys = Object.keys(CARRIER_ASN_LABELS);
  for (let i = 0; i < keys.length; i++) {
    const c = CARRIER_ASN_LABELS[keys[i]];
    if (c.asns.indexOf(n) >= 0) return c.label;
  }
  return "";
}

function ipFamily(ip) {
  if (typeof ip !== "string") return null;
  if (ip.indexOf(":") >= 0) return 6;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return 4;
  return null;
}

function cloneBaseline(baseline) {
  const b = (baseline && typeof baseline === "object") ? baseline : {};
  const ips = Array.isArray(b.ips) ? b.ips.slice() : [];
  const known = Array.isArray(b.knownProxyIps) ? b.knownProxyIps.slice() : [];
  return { ips, knownProxyIps: known };
}

function findEntry(list, ip) {
  if (!Array.isArray(list) || typeof ip !== "string") return null;
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].ip === ip) return list[i];
  }
  return null;
}

/**
 * 解析 resolveProxy 返回的 PAC 风格 fallback 列表（分号分隔，保留顺序）。
 *  - 'DIRECT' → {proxyOn:false}
 *  - 'PROXY 127.0.0.1:7890' / 'SOCKS5 127.0.0.1:10808' → {proxyOn:true}
 *  - 'PROXY 127.0.0.1:7890; DIRECT' → {proxyOn:true, entries:[...]}（保留 fallback）
 *  - 空串 / 非字符串 / 解析不出任何有效项 → {proxyOn:null, error}（解析失败
 *    应判“未知”，不要默认无代理——见设计 §六测试清单第 1 项括号里的纠正）。
 */
function parseProxyString(str) {
  const raw = (typeof str === "string") ? str : "";
  const entries = raw.split(";").map((s) => s.trim()).filter(Boolean);
  if (!entries.length) {
    return { proxyOn: null, first: null, raw, entries: [], error: "empty-proxy-string" };
  }
  const first = entries[0];
  const head = first.split(/\s+/)[0].toUpperCase();
  if (head === "DIRECT") {
    return { proxyOn: false, first, raw, entries, error: null };
  }
  if (head === "PROXY" || head === "SOCKS" || head === "SOCKS4" || head === "SOCKS5" || head === "HTTPS") {
    return { proxyOn: true, first, raw, entries, error: null };
  }
  return { proxyOn: null, first, raw, entries, error: "unknown-proxy-token:" + head };
}

/**
 * 判定表（设计 §三.1，最终版）。纯函数，不读写基线（首次实测 IP 绝不
 * 自动进基线——调用方只在用户显式确认后才写）。
 *  - proxyOn===null → error（resolveProxy 失败/解析失败，不猜）
 *  - proxyOn===true → proxy（出口在基线内也判代理在线：规则分流，splitTunnel=true）
 *  - proxyOn===false + 无出口 IP → error（trace 拉不到/超时）
 *  - proxyOn===false + 基线为空 → unconfirmed（首次运行，绝不默认本地在线）
 *  - proxyOn===false + 出口在基线内 → local
 *  - proxyOn===false + 出口在 knownProxyIps 里 → proxy（TUN/透明代理疑似）
 *  - 其余 → unknown-ip（换网络/宽带 IP 变了/首次见到的 TUN 出口）
 * baseline 可传 {ips, knownProxyIps} 或 ips 数组；knownProxyIps 可单独传。
 */
function decideProxyState(input) {
  const o = input || {};
  const proxyOn = (o.proxyOn === true) ? true : ((o.proxyOn === false) ? false : null);
  const egressIp = (typeof o.egressIp === "string" && o.egressIp) ? o.egressIp : null;
  const baseline = cloneBaseline(o.baseline);
  const known = Array.isArray(o.knownProxyIps) ? o.knownProxyIps : baseline.knownProxyIps;
  const ips = Array.isArray(o.baseline) ? o.baseline : baseline.ips;
  const inBaseline = !!findEntry(ips, egressIp);
  const knownProxy = !!findEntry(known, egressIp);
  const baselineEntry = findEntry(ips, egressIp);

  if (proxyOn === null) {
    return { state: "error", reason: "proxy-unresolved", inBaseline, knownProxy, splitTunnel: false, baselineEntry };
  }
  if (proxyOn === true) {
    return {
      state: "proxy",
      reason: inBaseline ? "proxy-on-split" : "proxy-on",
      inBaseline, knownProxy, splitTunnel: inBaseline, baselineEntry,
    };
  }
  if (!egressIp) {
    return { state: "error", reason: "egress-failed", inBaseline: false, knownProxy: false, splitTunnel: false, baselineEntry: null };
  }
  if (!ips.length) {
    return { state: "unconfirmed", reason: "baseline-empty", inBaseline: false, knownProxy, splitTunnel: false, baselineEntry: null };
  }
  if (inBaseline) {
    return { state: "local", reason: "in-baseline", inBaseline: true, knownProxy, splitTunnel: false, baselineEntry };
  }
  if (knownProxy) {
    return { state: "proxy", reason: "known-proxy-ip", inBaseline: false, knownProxy: true, splitTunnel: false, baselineEntry: null };
  }
  return { state: "unknown-ip", reason: "egress-unknown", inBaseline: false, knownProxy: false, splitTunnel: false, baselineEntry: null };
}

/**
 * 解析 `reg query` 输出（只读 HKCU，不写注册表）：
 *   ProxyEnable    REG_DWORD    0x1
 *   ProxyServer    REG_SZ    127.0.0.1:7890
 *   AutoConfigURL  REG_SZ    http://...
 *   AutoDetect     REG_DWORD    0x0
 * 返回 {available, proxyEnable, proxyServer, autoConfigUrl, autoDetect,
 * hasPacConfig, error}。PAC 模式（AutoConfigURL 非空、ProxyEnable=0）下
 * hasPacConfig=true——只断言“有 PAC 配置”，不断言有代理（ProxyEnable
 * 只对 ProxyServer 生效，对 PAC/WPAD 无效）。
 */
function parseRegQueryOutput(text) {
  const out = {
    available: false,
    proxyEnable: null,
    proxyServer: null,
    autoConfigUrl: null,
    autoDetect: null,
    hasPacConfig: false,
    error: null,
  };
  if (typeof text !== "string" || !text) {
    out.error = "empty-output";
    return out;
  }
  let seen = false;
  text.split(/\r?\n/).forEach((line) => {
    const m = /^\s+(ProxyEnable|ProxyServer|AutoConfigURL|AutoDetect)\s+REG_\w+\s+(.*)$/.exec(line);
    if (!m) return;
    seen = true;
    const key = m[1];
    const val = (m[2] || "").trim();
    if (key === "ProxyEnable") out.proxyEnable = parseInt(val, 16) === 1 ? 1 : (parseInt(val, 16) === 0 ? 0 : null);
    else if (key === "ProxyServer") out.proxyServer = val || null;
    else if (key === "AutoConfigURL") out.autoConfigUrl = val || null;
    else if (key === "AutoDetect") out.autoDetect = parseInt(val, 16) === 1 ? 1 : (parseInt(val, 16) === 0 ? 0 : null);
  });
  if (!seen) {
    out.error = "no-values";
    return out;
  }
  out.available = true;
  out.hasPacConfig = !!out.autoConfigUrl;
  return out;
}

/* 默认 reg 执行器：child_process.execFile（只读查询，3 秒超时） */
function defaultExecFile(file, args, options, callback) {
  const cp = require("child_process");
  return cp.execFile(file, args, options, callback);
}

/**
 * 读 Windows 注册表（辅助信号，失败静默忽略，不阻塞判定）。
 * deps.execFile 可注入（测试用），签名与 child_process.execFile 一致。
 * 非 Windows 或 reg 不可用 → {available:false, error}。
 */
function readProxyRegistry(deps) {
  const execFile = (deps && deps.execFile) || defaultExecFile;
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    try {
      execFile("reg", ["query", REG_KEY], { timeout: 3000, windowsHide: true }, (err, stdout) => {
        if (err) return finish({ available: false, proxyEnable: null, proxyServer: null, autoConfigUrl: null, autoDetect: null, hasPacConfig: false, error: "reg-query-failed" });
        finish(parseRegQueryOutput(stdout ? String(stdout) : ""));
      });
    } catch (e) {
      finish({ available: false, proxyEnable: null, proxyServer: null, autoConfigUrl: null, autoDetect: null, hasPacConfig: false, error: "reg-exec-error" });
    }
  });
}

/**
 * 解析 trace 文本里的 warp= 字段（probe.parseTrace 不返回 warp，这里只补这一个字段）。
 */
function parseTraceWarp(text) {
  if (typeof text !== "string") return null;
  const m = /(?:^|\n)\s*warp=([^\r\n]*)/.exec(text);
  return m ? (m[1].trim() || null) : null;
}

/* 默认 fetch：Electron 主进程 net.fetch（Chromium 网络栈，走系统代理）。
   拿不到时返回失败（getEgressIp 静默回退，绝不抛）。 */
function defaultFetch(url, opts) {
  try {
    const electron = require("electron");
    const net = electron && electron.net;
    if (net && typeof net.fetch === "function") return net.fetch(url, opts);
  } catch (e) { /* 不是 Electron 环境 */ }
  return Promise.reject(new Error("no-fetch"));
}

function fetchWithTimeout(fetchFn, url, timeoutMs) {
  const ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
  let p;
  try {
    p = fetchFn(url, ctrl ? { signal: ctrl.signal } : undefined);
  } catch (e) {
    return Promise.resolve(null);
  }
  /* 单一定时器：fetch 先回就清掉；超时先 abort（尽力）再直接返回 null——
     即使 fetch 忽略 signal 也不挂住（1.3.5：Lei 实测徽章卡死根因之一）。 */
  return new Promise((resolve) => {
    const timer = setTimeout(() => { if (ctrl) ctrl.abort(); resolve(null); }, timeoutMs);
    Promise.resolve(p).then(
      (res) => { clearTimeout(timer); resolve(res); },
      () => { clearTimeout(timer); resolve(null); }
    );
  });
}

/**
 * 取出口 IP：net.fetch 走 trace（主用），/meta 只做可选 ASN 补充。
 * deps.fetch 可注入（测试用）；默认 Electron net.fetch。
 * 返回 {ok, ip, family, colo, loc, warp, asn, org, error}。
 * trace 拉不到 / 解析不到 ip= → {ok:false}；meta 403/超时/解析失败 →
 * 静默回退 trace-only（asn/org 为 null），绝不阻塞判定。
 */
async function getEgressIp(deps) {
  const fetchFn = (deps && deps.fetch) || defaultFetch;
  const timeoutMs = (deps && deps.timeoutMs) || CHECK_TIMEOUT_MS;
  const readMs = (deps && deps.readTimeoutMs) || READ_TIMEOUT_MS;
  const out = { ok: false, ip: null, family: null, colo: null, loc: null, warp: null, asn: null, org: null, error: null };
  const traceRes = await fetchWithTimeout(fetchFn, TRACE_URL, timeoutMs);
  if (!traceRes) {
    out.error = "trace-fetch-failed";
    return out;
  }
  let traceText = "";
  try {
    const t = await withTimeout(traceRes.text(), readMs);
    if (t === TIMEOUT) {
      out.error = "trace-read-timeout";
      return out;
    }
    traceText = t;
  } catch (e) {
    out.error = "trace-read-failed";
    return out;
  }
  /* 复用 probe.js 的 parseTrace（ip/colo/loc），warp 另补 */
  let parsed = { ip: null, colo: null, loc: null };
  try {
    parsed = require("./probe").parseTrace(traceText);
  } catch (e) {
    const m = /(?:^|\n)\s*ip=([^\r\n]*)/.exec(traceText || "");
    parsed = { ip: m ? m[1].trim() : null, colo: null, loc: null };
  }
  if (!parsed.ip) {
    out.error = "trace-no-ip";
    return out;
  }
  out.ok = true;
  out.ip = parsed.ip;
  out.family = ipFamily(parsed.ip);
  out.colo = parsed.colo || null;
  out.loc = parsed.loc || null;
  out.warp = parseTraceWarp(traceText);
  /* /meta 只补 ASN/org：失败静默回退 trace-only */
  const metaRes = await fetchWithTimeout(fetchFn, META_URL, timeoutMs);
  if (metaRes) {
    try {
      const meta = await withTimeout(metaRes.json(), readMs);
      if (meta !== TIMEOUT && meta && typeof meta === "object") {
        if (typeof meta.asn === "number" && isFinite(meta.asn)) out.asn = meta.asn;
        if (typeof meta.asOrganization === "string" && meta.asOrganization) out.org = meta.asOrganization;
      }
    } catch (e) { /* 403 挑战页 / 非 JSON / 超时：忽略，trace-only */ }
  }
  return out;
}

/**
 * 疑似 TUN 虚拟网卡提示（只做详情页提示行，不参与判定）。
 * deps.networkInterfaces 可注入；默认 os.networkInterfaces()。
 * 返回第一个疑似网卡名，没有返回 null。
 */
function detectTunInterfaces(deps) {
  let ifaces = null;
  try {
    const fn = (deps && deps.networkInterfaces) || require("os").networkInterfaces;
    ifaces = fn();
  } catch (e) {
    return null;
  }
  if (!ifaces || typeof ifaces !== "object") return null;
  const names = Object.keys(ifaces);
  for (let i = 0; i < names.length; i++) {
    if (TUN_NAME_RE.test(names[i])) return names[i];
  }
  return null;
}

/* ================= 基线维护（上限 20，按 lastSeenAt/markedAt 最旧的淘汰） ================= */

function addBaselineIp(baseline, entry, max) {
  const b = cloneBaseline(baseline);
  const limit = (typeof max === "number" && max > 0) ? Math.floor(max) : BASELINE_MAX;
  const now = Date.now();
  const ip = entry && entry.ip;
  if (typeof ip !== "string" || !ip) return b;
  const cur = findEntry(b.ips, ip);
  if (cur) {
    cur.lastSeenAt = now;
    if (entry.label !== undefined) cur.label = entry.label;
    if (entry.asn !== undefined) cur.asn = entry.asn;
    if (entry.org !== undefined) cur.org = entry.org;
  } else {
    b.ips.push({
      ip,
      family: ipFamily(ip),
      label: (entry && entry.label) || "",
      asn: (entry && typeof entry.asn === "number") ? entry.asn : null,
      org: (entry && entry.org) || null,
      addedAt: now,
      lastSeenAt: now,
    });
  }
  while (b.ips.length > limit) {
    let oldestIdx = 0;
    for (let i = 1; i < b.ips.length; i++) {
      if ((b.ips[i].lastSeenAt || 0) < (b.ips[oldestIdx].lastSeenAt || 0)) oldestIdx = i;
    }
    b.ips.splice(oldestIdx, 1);
  }
  return b;
}

function removeBaselineIp(baseline, ip) {
  const b = cloneBaseline(baseline);
  const before = b.ips.length;
  b.ips = b.ips.filter((e) => e && e.ip !== ip);
  return { baseline: b, removed: b.ips.length !== before };
}

function addKnownProxyIp(baseline, entry, max) {
  const b = cloneBaseline(baseline);
  const limit = (typeof max === "number" && max > 0) ? Math.floor(max) : BASELINE_MAX;
  const now = Date.now();
  const ip = entry && entry.ip;
  if (typeof ip !== "string" || !ip) return b;
  const cur = findEntry(b.knownProxyIps, ip);
  if (cur) {
    cur.markedAt = now;
    if (entry.asn !== undefined) cur.asn = entry.asn;
    if (entry.org !== undefined) cur.org = entry.org;
  } else {
    b.knownProxyIps.push({
      ip,
      family: ipFamily(ip),
      asn: (entry && typeof entry.asn === "number") ? entry.asn : null,
      org: (entry && entry.org) || null,
      markedAt: now,
    });
  }
  while (b.knownProxyIps.length > limit) {
    let oldestIdx = 0;
    for (let i = 1; i < b.knownProxyIps.length; i++) {
      if ((b.knownProxyIps[i].markedAt || 0) < (b.knownProxyIps[oldestIdx].markedAt || 0)) oldestIdx = i;
    }
    b.knownProxyIps.splice(oldestIdx, 1);
  }
  return b;
}

/**
 * 一次完整检测（主进程 IPC native:getProxyStatus 调这个）。
 * opts: {session, reload, baseline}；session 是
 * mainWindow.webContents.session（resolveProxy / forceReloadProxyConfig
 * 都挂在它上面）。reload=true 时先 forceReloadProxyConfig 再 resolveProxy
 * （启动/焦点/pre-flight 传 true，60 秒轮询传 false）。
 * deps: {fetch, execFile, networkInterfaces, timeoutMs, hardTimeoutMs,
 * readTimeoutMs, reloadTimeoutMs, resolveTimeoutMs}（测试注入用）。
 * 返回完整状态对象；任何一步失败都不抛，失败态统一是 state:"error"。
 * 硬超时：整段 Promise.race（默认 10 秒），超时返回 state:"error" 而不是挂住
 * （1.3.5：Lei 实测徽章卡死——任一子步骤挂住都会让 IPC 承诺永不结算）。
 */
async function checkStatus(opts, deps) {
  const d = deps || {};
  const hardMs = (typeof d.hardTimeoutMs === "number" && d.hardTimeoutMs > 0) ? d.hardTimeoutMs : CHECK_HARD_TIMEOUT_MS;
  const timeoutResult = {
    state: "error",
    reason: "check-timeout",
    proxyOn: null,
    proxyRaw: "",
    proxyFirst: null,
    proxyEntries: [],
    proxyError: "check-timeout",
    registry: { available: false, proxyEnable: null, proxyServer: null, autoConfigUrl: null, autoDetect: null, hasPacConfig: false, error: "check-timeout" },
    egressIp: null,
    egressFamily: null,
    colo: null,
    loc: null,
    warp: null,
    asn: null,
    org: null,
    egressError: "check-timeout",
    inBaseline: false,
    baselineEntry: null,
    knownProxy: false,
    splitTunnel: false,
    tunHint: null,
    checkedAt: Date.now(),
    error: "check-timeout",
  };
  return Promise.race([
    checkStatusInner(opts, deps),
    new Promise((resolve) => setTimeout(() => resolve(timeoutResult), hardMs)),
  ]);
}

async function checkStatusInner(opts, deps) {
  const o = opts || {};
  const d = deps || {};
  const baseline = cloneBaseline(o.baseline);
  const checkedAt = Date.now();

  /* 信号 A：resolveProxy（先按需重读系统代理配置） */
  let proxyParsed = { proxyOn: null, first: null, raw: "", entries: [], error: "no-session" };
  const session = o.session || null;
  const reloadMs = (d && d.reloadTimeoutMs) || RELOAD_TIMEOUT_MS;
  const resolveMs = (d && d.resolveTimeoutMs) || RESOLVE_TIMEOUT_MS;
  if (session) {
    try {
      if (o.reload && typeof session.forceReloadProxyConfig === "function") {
        /* 1.3.5：重读挂住也不阻塞，超时当失败继续用当前配置解析 */
        await withTimeout(session.forceReloadProxyConfig(), reloadMs);
      }
    } catch (e) { /* 重读失败不阻塞：继续用当前配置解析 */ }
    try {
      if (typeof session.resolveProxy === "function") {
        const raw = await withTimeout(session.resolveProxy(PROXY_TARGET_URL), resolveMs);
        proxyParsed = (raw === TIMEOUT)
          ? { proxyOn: null, first: null, raw: "", entries: [], error: "resolve-proxy-timeout" }
          : parseProxyString(raw);
      } else {
        proxyParsed = { proxyOn: null, first: null, raw: "", entries: [], error: "no-resolve-proxy" };
      }
    } catch (e) {
      proxyParsed = { proxyOn: null, first: null, raw: "", entries: [], error: "resolve-proxy-failed" };
    }
  }

  /* 注册表佐证（只读，失败忽略）与信号 C（TUN 提示行，不参与判定）可并行 */
  const [registry, egress, tunHint] = await Promise.all([
    readProxyRegistry(d).catch(() => ({ available: false, proxyEnable: null, proxyServer: null, autoConfigUrl: null, autoDetect: null, hasPacConfig: false, error: "registry-error" })),
    getEgressIp(d).catch(() => ({ ok: false, ip: null, family: null, colo: null, loc: null, warp: null, asn: null, org: null, error: "egress-error" })),
    Promise.resolve().then(() => detectTunInterfaces(d)),
  ]);

  const decided = decideProxyState({
    proxyOn: proxyParsed.proxyOn,
    egressIp: egress.ok ? egress.ip : null,
    baseline,
  });

  let error = null;
  if (decided.state === "error") {
    error = proxyParsed.error || (egress.ok ? null : (egress.error || "detection-failed")) || "detection-failed";
  }

  return {
    state: decided.state,
    reason: decided.reason,
    proxyOn: proxyParsed.proxyOn,
    proxyRaw: proxyParsed.raw,
    proxyFirst: proxyParsed.first,
    proxyEntries: proxyParsed.entries,
    proxyError: proxyParsed.error,
    registry,
    egressIp: egress.ok ? egress.ip : null,
    egressFamily: egress.ok ? egress.family : null,
    colo: egress.ok ? egress.colo : null,
    loc: egress.ok ? egress.loc : null,
    warp: egress.ok ? egress.warp : null,
    asn: egress.ok ? egress.asn : null,
    org: egress.ok ? egress.org : null,
    egressError: egress.ok ? null : egress.error,
    inBaseline: decided.inBaseline,
    baselineEntry: decided.baselineEntry,
    knownProxy: decided.knownProxy,
    splitTunnel: decided.splitTunnel,
    tunHint,
    checkedAt,
    error,
  };
}

module.exports = {
  parseProxyString,
  decideProxyState,
  parseRegQueryOutput,
  readProxyRegistry,
  getEgressIp,
  detectTunInterfaces,
  suggestLabel,
  ipFamily,
  cloneBaseline,
  findEntry,
  addBaselineIp,
  removeBaselineIp,
  addKnownProxyIp,
  checkStatus,
  TRACE_URL,
  META_URL,
  PROXY_TARGET_URL,
  CHECK_TIMEOUT_MS,
  CHECK_HARD_TIMEOUT_MS,
  BASELINE_MAX,
};
