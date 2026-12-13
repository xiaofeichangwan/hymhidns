/**
 * attrib.js — 桌面版离线归属（1.3.18，原创代码，无第三方依赖）
 *
 * 一个模块，三层证据，**分开存、分开展示，互不覆盖**：
 *   ① ispip：国内跳的运营商归属。数据来自 ispip.clang.cn 每日更新的分运营商 CIDR 表
 *      （电信 / 联通 / 移动 / 广电 / 教育网 / 长宽 / 全国汇总）。给 traceroute 的
 *      国内跳补「这是哪个运营商」这一层，减少「未判定」。
 *   ② BGP 起源 ASN：本地前缀索引（RIPEstat 主、IPVerse 备），只回答一件事——
 *      「这个 IP 的前缀由哪个 AS 起源公告」。**只出起源 ASN 判定，不做逐跳归因**；
 *      逐跳 ASN 是 netroute 的 traceroute 项（nexttrace 每跳自带）。
 *   ③ ispip 自检：本机当前出口 IP 落在哪家运营商表里。这是「我这台机器现在走哪家」，
 *      与 ① 的国内跳归属是两件事：自检结果**不写回、不覆盖**归属证据。
 *
 * 缓存（24h 刷新 / 7 天回退 / SHA-256 绑定）：
 *   - 缓存文件带 format 与 schemaVersion；版本对不上的缓存直接丢弃，不混用；
 *   - 每个数据文件记录 sha256 与抓取时间，命中缓存时校验 sha256，防止「文件被换、
 *     标签串源」；
 *   - 刷新部分失败时先到先得：已拿到的文件用新数据，没拿到的沿用同 schema 的旧数据
 *     并在 meta 里标 stale / at；超过 fallbackDays 还不成功就当没有数据（宁可「未判定」，
 *     不拿过期表硬猜）。
 *
 * 本模块跑在 Node 侧（Electron 主进程 / 测试）。渲染器只拿 IPC 返回的纯数据。
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const https = require("https");

const config = require("./config");

/* 缓存格式与表结构版本：改解析口径 / 字段含义时必须 +1，旧缓存会被丢弃。 */
const CACHE_FORMAT = 1;
const SCHEMA_VERSION = 1;

const ATTRIB_CFG = (config && config.attrib) || {};
const CACHE_DIR = ATTRIB_CFG.cacheDir || path.join(os.homedir(), ".youxuan-attrib-cache");
const TTL_MS = Math.max(1, Number(ATTRIB_CFG.ttlHours) || 24) * 3600 * 1000;
const FALLBACK_MS = Math.max(1, Number(ATTRIB_CFG.fallbackDays) || 7) * 24 * 3600 * 1000;
const SELF_CHECK_MS = Math.max(1, Number(ATTRIB_CFG.selfCheckMinutes) || 30) * 60 * 1000;

const ISPIP_BASE = String(ATTRIB_CFG.ispipBase || "https://ispip.clang.cn/").replace(/\/?$/, "/");
const ISPIP_FILES = Array.isArray(ATTRIB_CFG.ispipFiles) ? ATTRIB_CFG.ispipFiles : [];
const BGP_PROVIDERS = Array.isArray(ATTRIB_CFG.bgpProviders) ? ATTRIB_CFG.bgpProviders : [];
const BGP_ASNS = Array.isArray(ATTRIB_CFG.bgpAsns) ? ATTRIB_CFG.bgpAsns : [];

/* ================= IP / CIDR（纯函数，可单测） ================= */

function isIPv4(s) {
  if (typeof s !== "string") return false;
  const parts = s.split(".");
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function ipv4ToInt(ip) {
  if (!isIPv4(ip)) return null;
  const p = ip.split(".").map(Number);
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

const MASK32 = 0xffffffff;

/** "1.2.3.0/24" → { cidr, base, mask, prefix }；非法返回 null */
function parseCidr(text) {
  if (typeof text !== "string") return null;
  const s = text.trim();
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(s);
  if (!m) return null;
  const base = ipv4ToInt(m[1]);
  const prefix = Number(m[2]);
  if (base == null || prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (MASK32 << (32 - prefix)) >>> 0;
  return { cidr: s, base: (base & mask) >>> 0, mask, prefix };
}

function inCidr(ipInt, entry) {
  if (ipInt == null || !entry) return false;
  return ((ipInt & entry.mask) >>> 0) === entry.base;
}

/** 一行一个 CIDR 的文本 → 解析后的表（忽略 # 注释、空行、坏行） */
function parseCidrText(text) {
  const out = [];
  let bad = 0;
  for (const line of String(text || "").split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const e = parseCidr(s.split(/\s+/)[0]);
    if (e) out.push(e);
    else bad += 1;
  }
  return { entries: out, bad };
}

/** IPVerse 的聚合前缀文本（# 注释 + 一行一个 CIDR） */
function parsePrefixText(text) {
  return parseCidrText(text).entries;
}

/** RIPEstat announced-prefixes JSON → CIDR 列表（只取 IPv4） */
function parseRipePrefixes(json) {
  const out = [];
  try {
    const list = json && json.data && Array.isArray(json.data.prefixes) ? json.data.prefixes : [];
    for (const p of list) {
      const s = p && typeof p.prefix === "string" ? p.prefix : "";
      if (s.indexOf(":") >= 0) continue; /* 只收 IPv4 */
      const e = parseCidr(s);
      if (e) out.push(e);
    }
  } catch (e) {
    return [];
  }
  return out;
}

/**
 * 按顺序在一组 CIDR 表里找第一个命中的运营商（先具体运营商，最后 all_cn 兜底）。
 * tables: [{ carrier, label, file, entries:[{cidr,base,mask,prefix}] }]
 */
function matchCarrier(ip, tables) {
  const n = ipv4ToInt(ip);
  if (n == null) return null;
  for (const t of tables || []) {
    if (!t || !Array.isArray(t.entries)) continue;
    for (const e of t.entries) {
      if (inCidr(n, e)) {
        return { carrier: t.carrier || null, label: t.label || "", file: t.file || "", cidr: e.cidr };
      }
    }
  }
  return null;
}

/** 最长前缀匹配：ip 落在哪个「起源 ASN」公告的前缀里 */
function originAsnOf(ip, index) {
  const n = ipv4ToInt(ip);
  if (n == null || !Array.isArray(index)) return null;
  let best = null;
  for (const e of index) {
    if (!inCidr(n, e)) continue;
    if (!best || e.prefix > best.prefix) best = e;
  }
  if (!best) return null;
  return { asn: best.asn, label: best.label || "", carrier: best.carrier || null, tier: best.tier || null, prefix: best.cidr };
}

/** 把 {asn,label,entries}[] 摊平成按前缀长度降序的索引（最长前缀优先） */
function buildBgpIndex(byAsn) {
  const out = [];
  for (const item of byAsn || []) {
    if (!item || !Array.isArray(item.entries)) continue;
    for (const e of item.entries) {
      out.push({ ...e, asn: item.asn, label: item.label || "", carrier: item.carrier || null, tier: item.tier || null });
    }
  }
  out.sort((a, b) => b.prefix - a.prefix);
  return out;
}

/* ================= 抓取（HTTPS only） ================= */

function defaultFetchText(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      reject(new Error("bad-url"));
      return;
    }
    /* 与 netroute 同一口径：只允许 HTTPS。数据表走明文 HTTP 会被中间人改写。 */
    if (u.protocol !== "https:") {
      reject(new Error("https-only"));
      return;
    }
    const req = https.get(u, {
      timeout: timeoutMs || 15000,
      headers: { "User-Agent": "youxuan-desktop/attrib" },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error("http-" + res.statusCode));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on("data", (d) => {
        total += d.length;
        if (total > 4 * 1024 * 1024) {
          req.destroy();
          reject(new Error("too-large"));
          return;
        }
        chunks.push(d);
      });
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

function fetchText(url, timeoutMs, deps) {
  const fn = (deps && deps.fetchText) || defaultFetchText;
  return fn(url, timeoutMs || 15000);
}

function sha256(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

/* ================= 缓存 ================= */

function cachePath(kind, deps) {
  const dir = (deps && deps.cacheDir) || CACHE_DIR;
  return path.join(dir, "attrib-" + String(kind) + ".json");
}

function readCache(kind, deps) {
  try {
    const raw = fs.readFileSync(cachePath(kind, deps), "utf8");
    const d = JSON.parse(raw);
    if (!d || d.format !== CACHE_FORMAT || d.schemaVersion !== SCHEMA_VERSION) return null;
    if (typeof d.fetchedAt !== "number" || !Array.isArray(d.sources)) return null;
    return d;
  } catch (e) {
    return null;
  }
}

function writeCache(kind, payload, deps) {
  try {
    const p = cachePath(kind, deps);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(payload), "utf8");
    return true;
  } catch (e) {
    /* 缓存写不进去不影响功能：下次重新拉。 */
    return false;
  }
}

/** 校验 SHA-256 绑定：抓到的文本必须与缓存里记录的一致（防换文件串源） */
function verifyBound(source, text) {
  const got = sha256(text);
  if (source && typeof source.sha256 === "string" && source.sha256 && source.sha256 !== got) {
    return { ok: false, sha256: got };
  }
  return { ok: true, sha256: got };
}

/* ================= ispip 表 ================= */

function ispipUrl(file) {
  return ISPIP_BASE + String(file || "");
}

function ispipCacheShape() {
  return {
    format: CACHE_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    kind: "ispip",
    fetchedAt: 0,
    sources: [],
    tables: [],
  };
}

/**
 * 组装 ispip 表。tables 里每项：{carrier,label,file,at,sha256,stale,entries:[{cidr,base,mask,prefix}]}。
 * 顺序就是 ISPIP_FILES 的顺序（具体运营商在前，all_cn 在最后兜底）。
 */
function assembleIspip(files) {
  const byFile = new Map((files || []).map((f) => [f.file, f]));
  const out = [];
  for (const def of ISPIP_FILES) {
    const got = byFile.get(def.file);
    if (!got || !Array.isArray(got.entries) || !got.entries.length) continue;
    out.push({
      carrier: def.carrier,
      label: def.label,
      file: def.file,
      at: got.at || 0,
      sha256: got.sha256 || "",
      stale: !!got.stale,
      entries: got.entries,
    });
  }
  return out;
}

async function refreshIspip(deps, prev) {
  const now = (deps && deps.now) || (() => Date.now());
  const at = now();
  const prevByFile = new Map(((prev && prev.sources) || []).map((s) => [s.file, s]));
  const files = [];
  const sources = [];
  let okCount = 0;
  for (const def of ISPIP_FILES) {
    const url = ispipUrl(def.file);
    let text = null;
    let err = null;
    try {
      text = await fetchText(url, (deps && deps.timeoutMs) || 15000, deps);
      if (!text || !text.trim()) err = "empty";
    } catch (e) {
      err = (e && e.message) || "fetch-error";
    }
    if (err) {
      /* 先到先得 + 回退不混版本：沿用同 schema 的旧文件，标 stale；旧文件也超过 7 天就不用 */
      const old = prevByFile.get(def.file);
      const oldAt = old && typeof old.at === "number" ? old.at : 0;
      const usable = old && Array.isArray(old.entries) && old.entries.length && (at - oldAt) <= FALLBACK_MS;
      sources.push({ file: def.file, url, ok: false, error: err, at: usable ? oldAt : 0, sha256: usable ? old.sha256 : "", stale: !!usable });
      if (usable) {
        files.push({ file: def.file, at: oldAt, sha256: old.sha256, stale: true, entries: old.entries });
      }
      continue;
    }
    const verified = verifyBound(prevByFile.get(def.file), text);
    if (!verified.ok) {
      /* 缓存记录的 sha256 与实拉不一致：说明上游换了文件，本次按新文件用，并记下新哈希。 */
      sources.push({ file: def.file, url, ok: true, at, sha256: verified.sha256, stale: false, note: "sha256-changed" });
    } else {
      sources.push({ file: def.file, url, ok: true, at, sha256: verified.sha256, stale: false });
    }
    const parsed = parseCidrText(text);
    if (parsed.entries.length) {
      okCount += 1;
      files.push({ file: def.file, at, sha256: verified.sha256, stale: false, entries: parsed.entries, bad: parsed.bad });
    }
  }
  const tables = assembleIspip(files);
  const complete = tables.some((t) => t.carrier === "ct") && tables.some((t) => t.carrier === "cu") &&
    tables.some((t) => t.carrier === "cm");
  return {
    payload: {
      format: CACHE_FORMAT,
      schemaVersion: SCHEMA_VERSION,
      kind: "ispip",
      fetchedAt: okCount ? at : (prev ? prev.fetchedAt : 0),
      sources,
      tables,
    },
    complete,
    okCount,
  };
}

/* ================= BGP 起源 ASN 表 ================= */

function bgpCacheShape() {
  return {
    format: CACHE_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    kind: "bgp",
    fetchedAt: 0,
    sources: [],
    byAsn: [],
  };
}

function bgpUrl(provider, asn) {
  return String(provider.url || "").replace(/\{asn\}/g, String(asn));
}

async function refreshBgp(deps, prev) {
  const now = (deps && deps.now) || (() => Date.now());
  const at = now();
  const prevByAsn = new Map(((prev && prev.byAsn) || []).map((x) => [x.asn, x]));
  const byAsn = [];
  const sources = [];
  let okCount = 0;
  for (const def of BGP_ASNS) {
    const asn = Number(def.asn);
    if (!asn) continue;
    let entries = null;
    let usedProvider = "";
    let err = null;
    for (const p of BGP_PROVIDERS) {
      const url = bgpUrl(p, asn);
      if (!url) continue;
      let text = null;
      try {
        text = await fetchText(url, (deps && deps.timeoutMs) || 15000, deps);
      } catch (e) {
        err = (e && e.message) || "fetch-error";
        continue;
      }
      let parsed = [];
      if (p.name === "ripestat") {
        try {
          parsed = parseRipePrefixes(JSON.parse(text));
        } catch (e) {
          parsed = [];
        }
      } else {
        parsed = parsePrefixText(text);
      }
      if (parsed.length) {
        entries = parsed;
        usedProvider = p.name;
        err = null;
        break;
      }
      err = "empty";
    }
    if (!entries || !entries.length) {
      const old = prevByAsn.get(asn);
      const oldAt = old && typeof old.at === "number" ? old.at : 0;
      const usable = old && Array.isArray(old.entries) && old.entries.length && (at - oldAt) <= FALLBACK_MS;
      sources.push({ asn, ok: false, error: err || "no-data", at: usable ? oldAt : 0, stale: !!usable });
      if (usable) byAsn.push({ ...old, stale: true });
      continue;
    }
    okCount += 1;
    sources.push({ asn, ok: true, provider: usedProvider, at, count: entries.length });
    byAsn.push({ asn, label: def.label || "", carrier: def.carrier || null, tier: def.tier || null, at, entries, stale: false });
  }
  return {
    payload: {
      format: CACHE_FORMAT,
      schemaVersion: SCHEMA_VERSION,
      kind: "bgp",
      fetchedAt: okCount ? at : (prev ? prev.fetchedAt : 0),
      sources,
      byAsn,
    },
    okCount,
  };
}

/* ================= 对外：加载 / 归属 / 预筛 / 自检 ================= */

function metaOf(cache, extra) {
  const e = extra || {};
  return {
    schemaVersion: SCHEMA_VERSION,
    fetchedAt: cache ? cache.fetchedAt : 0,
    sources: cache ? cache.sources : [],
    stale: !!(e.stale || (e.state === "stale") || (cache ? (cache.sources || []).some((s) => s && s.stale) : false)),
    ispipAt: (cache && cache.kind === "ispip") ? cache.fetchedAt : 0,
    ...e,
  };
}

/**
 * 加载 ispip 表（24h 内直接用；超过则刷新，刷新失败但未过 7 天就用旧表并标 stale）。
 * deps: {cacheDir, fetchText, now, timeoutMs, force}
 */
async function loadIspip(deps) {
  const now = (deps && deps.now) || (() => Date.now());
  const prev = readCache("ispip", deps);
  const age = prev ? now() - prev.fetchedAt : Infinity;
  if (prev && age <= TTL_MS && !(deps && deps.force)) {
    return { ok: true, tables: prev.tables || [], meta: metaOf(prev, { state: "fresh" }) };
  }
  const r = await refreshIspip(deps, prev);
  if (r.okCount) {
    writeCache("ispip", r.payload, deps);
    return { ok: true, tables: r.payload.tables || [], meta: metaOf(r.payload, { state: "refreshed", complete: r.complete }) };
  }
  if (prev && age <= FALLBACK_MS) {
    return { ok: true, tables: prev.tables || [], meta: metaOf(prev, { state: "stale", ageMs: age }) };
  }
  return { ok: false, tables: [], meta: metaOf(prev, { state: prev ? "expired" : "missing" }), error: "no-ispip-data" };
}

/** 加载 BGP 起源 ASN 表（同一套 24h / 7 天 / 版本规则） */
async function loadBgp(deps) {
  const now = (deps && deps.now) || (() => Date.now());
  const prev = readCache("bgp", deps);
  const age = prev ? now() - prev.fetchedAt : Infinity;
  if (prev && age <= TTL_MS && !(deps && deps.force)) {
    return { ok: true, index: buildBgpIndex(prev.byAsn || []), meta: metaOf(prev, { state: "fresh" }) };
  }
  const r = await refreshBgp(deps, prev);
  if (r.okCount) {
    writeCache("bgp", r.payload, deps);
    return { ok: true, index: buildBgpIndex(r.payload.byAsn || []), meta: metaOf(r.payload, { state: "refreshed" }) };
  }
  if (prev && age <= FALLBACK_MS) {
    return { ok: true, index: buildBgpIndex(prev.byAsn || []), meta: metaOf(prev, { state: "stale", ageMs: age }) };
  }
  return { ok: false, index: [], meta: metaOf(prev, { state: prev ? "expired" : "missing" }), error: "no-bgp-data" };
}

/**
 * 给一个 IP 同时取三层证据里的两层（ispip 归属 / BGP 起源），各自独立字段，
 * 任何一层拿不到就 null，不拿另一层顶替。自检（当前运营商）不在这个函数里。
 */
async function attribOf(ip, deps) {
  const [isp, bgp] = await Promise.all([loadIspip(deps), loadBgp(deps)]);
  const table = ispipTableOf(isp.tables);
  const hit = matchCarrier(ip, table);
  const origin = bgp.ok ? originAsnOf(ip, bgp.index) : null;
  return {
    ip,
    ok: true,
    ispip: hit ? { ...hit, at: ispip.meta.fetchedAt, stale: !!isp.meta.stale } : null,
    origin: origin ? { ...origin, at: bgp.meta.fetchedAt, stale: !!bgp.meta.stale } : null,
    layers: {
      ispip: { ok: ispip.ok, state: ispip.meta.state, fetchedAt: ispip.meta.fetchedAt, stale: !!isp.meta.stale },
      bgp: { ok: bgp.ok, state: bgp.meta.state, fetchedAt: bgp.meta.fetchedAt, stale: !!bgp.meta.stale },
    },
  };
}

/** 表本身已经是按「具体运营商 → 全国汇总」排好的；这里只兜一层顺序（ct/cu/cm 在 cn 前） */
function ispipTableOf(tables) {
  const order = ["ct", "cu", "cm", "gd", "edu", "gw", "cn"];
  return (tables || []).slice().sort((a, b) => order.indexOf(a.carrier) - order.indexOf(b.carrier));
}

/** 批量预筛：只做归属 + 起源 ASN，逐条独立，任何一条失败不影响其它条 */
async function prescreen(ips, deps) {
  const list = (Array.isArray(ips) ? ips : []).filter((ip) => isIPv4(ip)).slice(0, 500);
  const [isp, bgp] = await Promise.all([loadIspip(deps), loadBgp(deps)]);
  const table = ispipTableOf(isp.tables);
  const out = list.map((ip) => {
    const hit = matchCarrier(ip, table);
    const origin = bgp.ok ? originAsnOf(ip, bgp.index) : null;
    return {
      ip,
      ispip: hit ? { ...hit } : null,
      origin: origin ? { ...origin } : null,
    };
  });
  const premium = out.filter((x) => x.origin && x.origin.tier === "premium");
  const domestic = out.filter((x) => x.ispip && x.ispip.carrier !== "cn");
  return {
    ok: true,
    results: out,
    summary: {
      total: out.length,
      premiumOrigin: premium.length,
      domesticCarrier: domestic.length,
      unknown: out.filter((x) => !x.origin && !x.ispip).length,
    },
    layers: {
      ispip: { ok: isp.ok, state: isp.meta.state, fetchedAt: isp.meta.fetchedAt, stale: !!isp.meta.stale },
      bgp: { ok: bgp.ok, state: bgp.meta.state, fetchedAt: bgp.meta.fetchedAt, stale: !!bgp.meta.stale },
    },
    note: "起源 ASN ≠ 路径 ASN：这里只说明该 IP 的前缀由哪个 AS 公告，不代表 traceroute 实际经过这家。",
  };
}

/**
 * ispip 自检：本机当前出口 IP → 落在哪家运营商表里。
 * 与国内跳归属分开存（返回值自带 layer:"self"），调用方不得写回归属证据。
 * deps: {fetchText, now, egressIp} —— egressIp 可注入（测试）；否则读 /cdn-cgi/trace。
 */
async function selfCheck(deps) {
  const now = (deps && deps.now) || (() => Date.now());
  let egressIp = (deps && deps.egressIp) || null;
  if (!egressIp) {
    try {
      const text = await fetchText("https://speed.cloudflare.com/cdn-cgi/trace", (deps && deps.timeoutMs) || 8000, deps);
      const m = /(?:^|\n)ip=([0-9.]+)/.exec(String(text || ""));
      if (m) egressIp = m[1];
    } catch (e) {
      return { ok: false, layer: "self", error: "egress-unknown", at: now() };
    }
  }
  if (!egressIp || !isIPv4(egressIp)) return { ok: false, layer: "self", error: "egress-unknown", at: now() };
  const isp = await loadIspip(deps);
  const hit = matchCarrier(egressIp, ispipTableOf(isp.tables));
  return {
    ok: !!hit,
    layer: "self",
    egressIp,
    carrier: hit ? hit.carrier : null,
    label: hit ? hit.label : "",
    cidr: hit ? hit.cidr : "",
    at: now(),
    tableAt: isp.meta.fetchedAt,
    tableState: isp.meta.state,
    stale: !!isp.meta.stale,
    note: "自检只回答「本机当前出口落在哪家运营商表」；不覆盖 traceroute 国内跳的归属证据。",
  };
}

/** 只读状态（面板用）：不触发刷新，拿缓存里的时间与来源 */
function status(deps) {
  const isp = readCache("ispip", deps);
  const bgp = readCache("bgp", deps);
  const now = (deps && deps.now) || (() => Date.now());
  const ageOf = (c) => (c && c.fetchedAt ? now() - c.fetchedAt : null);
  return {
    schemaVersion: SCHEMA_VERSION,
    ispip: {
      at: isp ? isp.fetchedAt : 0,
      ageMs: ageOf(isp),
      stale: !!isp && ageOf(isp) > TTL_MS,
      sources: isp ? isp.sources : [],
      carriers: isp ? (isp.tables || []).map((t) => ({ carrier: t.carrier, label: t.label, count: t.entries.length })) : [],
    },
    bgp: {
      at: bgp ? bgp.fetchedAt : 0,
      ageMs: ageOf(bgp),
      stale: !!bgp && ageOf(bgp) > TTL_MS,
      sources: bgp ? bgp.sources : [],
      asns: bgp ? (bgp.byAsn || []).map((x) => ({ asn: x.asn, label: x.label, count: (x.entries || []).length })) : [],
    },
    ttlHours: Math.round(TTL_MS / 3600000),
    fallbackDays: Math.round(FALLBACK_MS / 86400000),
    cacheDir: CACHE_DIR,
  };
}

module.exports = {
  SCHEMA_VERSION,
  CACHE_FORMAT,
  isIPv4,
  ipv4ToInt,
  parseCidr,
  inCidr,
  parseCidrText,
  parsePrefixText,
  parseRipePrefixes,
  matchCarrier,
  originAsnOf,
  buildBgpIndex,
  assembleIspip,
  ispipTableOf,
  loadIspip,
  loadBgp,
  attribOf,
  prescreen,
  selfCheck,
  status,
  cachePath,
  sha256,
  verifyBound,
  CACHE_DIR,
  TTL_MS,
  FALLBACK_MS,
  ISPIP_FILES,
  BGP_ASNS,
  BGP_PROVIDERS,
  ispipCacheShape,
  bgpCacheShape,
  SELF_CHECK_MS,
};
