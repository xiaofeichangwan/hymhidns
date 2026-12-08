/**
 * test/v29-quality.test.js — 桌面版 1.3.2：优质 IP 库（内置 481 + 5 个分运营商实时源）
 *
 * 覆盖：内置池解析（481/0 无效/地区分布/0 个 CF）、cf.090227 #CF 误读回归 +
 * 归一化、DustinWin 标签、微测网 HTML、CloudFlareYes / VPS789 JSON、
 * ipInCidr / isTrueCfIp（含 AS209242 Spectrum 段）、fetchQualityPool、
 * fetchQualityLive（mock fetch：全成功 / 单源失败记 partial / cfyes POST
 * body / 拿不到官方段时不过滤）、refreshLibrary 返回 promise、版本断言。
 * 渲染器函数从交付文件原样抽出（v26v27-sync.test.js 的套路）。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const HTML_PATH = path.join(__dirname, "..", "renderer", "index.html");
const PKG_PATH = path.join(__dirname, "..", "package.json");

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
function extractArrayVar(src, name) {
  const re = new RegExp("var " + name + "\\s*=\\s*\\[");
  const m = re.exec(src);
  assert.ok(m, "var " + name + " not found in renderer");
  let i = src.indexOf("[", m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "[") depth++;
    else if (src[j] === "]") {
      depth--;
      if (depth === 0) return src.slice(m.index, j + 1);
    }
  }
  throw new Error("unbalanced brackets for var " + name);
}
function extractRegexVar(src, pattern) {
  const m = src.match(pattern);
  assert.ok(m, "var not found: " + pattern);
  return m[0];
}
function extractTemplateVar(src, name) {
  const start = src.indexOf("var " + name + " = `");
  assert.ok(start >= 0, "var " + name + " not found in renderer");
  const end = src.indexOf("`;", start);
  assert.ok(end > start, "template end not found for " + name);
  return src.slice(start, end + 2);
}
function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(a >= 0 && b > a, "block markers not found: " + startMarker);
  return src.slice(a, b);
}

function freshStats() {
  return {
    quality: { pool_count: 0, fetched: null, added: null, dup: null, invalid: null, status: null, updated: null },
    local: { pool_count: 0, fetched: null, added: null, dup: null, invalid: null, status: null, updated: null },
    ipdblib: { pool_count: 0, fetched: null, added: null, dup: null, invalid: null, status: null, updated: null },
  };
}

function loadRenderer() {
  const elMap = {};
  const sandbox = {
    window: {},
    $: (id) => elMap[id] || null,
    __el: elMap,
    pool: new Map(),
    srcOfIp: new Map(),
    srcStats: freshStats(),
    busyKey: null,
    srcNotice: null,
    currentTab: "sources",
    cfState: { cidrs: null, fetchedAt: null, loading: false, error: false },
    sampleCount: 100,
    logs: [],
    log: function (msg, level) { sandbox.logs.push({ msg, level }); },
    toast: function () {},
    renderSources: function () { sandbox.srcRenders = (sandbox.srcRenders || 0) + 1; },
    renderRegions: function () {},
    esc: (s) => String(s),
    fetch: async () => { throw new Error("fetch stub not set"); },
    AbortController, TextEncoder, TextDecoder,
    URL, /* 1.3.6 outboundUrlError 用 new URL 解析主机名 */
    setTimeout, clearTimeout,
    console,
  };
  const pieces = [
    extractVar(rendererScript, "REGION_NAMES"),
    extractVar(rendererScript, "TAG2REGION"),
    extractVar(rendererScript, "CARRIER_TAG_INFO"),
    extractFunction(rendererScript, "carrierTagOf"),
    extractBlock(rendererScript, "/* 中文名 → 地区码", "function detectRegion(tag){"),
    extractFunction(rendererScript, "detectRegion"),
    extractFunction(rendererScript, "isIPv4"),
    extractFunction(rendererScript, "isIPv6"),
    extractFunction(rendererScript, "jsonPoolItems"),
    extractFunction(rendererScript, "lineRegionHint"),
    extractBlock(rendererScript, "/* 解析列表文本：纯 IP、IP:端口#地区、CIDR 段、中文名", "function expandCidr("),
    extractFunction(rendererScript, "expandCidr"),
    extractFunction(rendererScript, "expandCidrList"),
    extractFunction(rendererScript, "ipToInt"),
    extractFunction(rendererScript, "intToIp"),
    extractFunction(rendererScript, "addToPool"),
    extractFunction(rendererScript, "mergeEntries"),
    extractTemplateVar(rendererScript, "QUALITY_POOL_TEXT"),
    extractArrayVar(rendererScript, "QUALITY_SOURCES"),
    extractVar(rendererScript, "QUALITY_UPSTREAM_GROUPS"),
    extractFunction(rendererScript, "qualityUpstreamOf"),
    /* 1.3.11 两个新源的 URL 常量 */
    ...["LIAOWAN_URL","Y6_BEST_URL","Y6_MOBILE_URL","Y6_CERNET_URL","Y6_POOL_URL"].map((n) => {
      const m = rendererScript.match(new RegExp("var " + n + " = \"[^\"]*\";"));
      assert.ok(m, "var " + n + " not found in renderer");
      return m[0];
    }),
    extractFunction(rendererScript, "csvSplitLine"),
    extractFunction(rendererScript, "parseIpPoolCsv"),
    extractVar(rendererScript, "CSV_COLO_REGION"),
    extractVar(rendererScript, "CSV_NET_CARRIER"),
    extractArrayVar(rendererScript, "CF_SPECTRUM_CIDRS"),
    extractArrayVar(rendererScript, "CF_IPS6_CIDRS"),
    /* 1.3.12：fetchQualityLive 要打快照日期、并统计 v6 是否被段过滤 */
    extractRegexVar(rendererScript, /var CF_IPS6_SNAPSHOT_AT = "[^"]*";/),
    extractFunction(rendererScript, "isIpTextV6"),
    extractFunction(rendererScript, "ipInCidr"),
    extractFunction(rendererScript, "ipv6ToHex"),
    extractFunction(rendererScript, "ipv6InCidr"),
    extractFunction(rendererScript, "isTrueCfIp"),
    extractFunction(rendererScript, "fetchPostText"),
    extractFunction(rendererScript, "normalizeCf090227"),
    extractFunction(rendererScript, "parseWettestHtml"),
    extractFunction(rendererScript, "cfyesEntries"),
    extractFunction(rendererScript, "vps789Entries"),
    extractFunction(rendererScript, "sleep"),
    extractFunction(rendererScript, "outboundUrlError"),
    extractFunction(rendererScript, "fetchWithTimeout"),
    extractFunction(rendererScript, "fetchWithRetry"),
    extractFunction(rendererScript, "fetchChain"),
    extractFunction(rendererScript, "ghMirror"),
    extractRegexVar(rendererScript, /var CF_IPS_URL = "[^"]*";/),
    extractRegexVar(rendererScript, /var CF_IPS_FALLBACKS = \[[\s\S]*?\n\];/),
    extractFunction(rendererScript, "refreshLibrary"),
    extractFunction(rendererScript, "ensureCfPrefixes"),
    extractFunction(rendererScript, "fetchQualityPool"),
    extractFunction(rendererScript, "markSrcSub"), /* N5：fetchQualityLive 逐源记健康，缺它会 ReferenceError */
    /* 1.3.13：fetchQualityLive 汇总入池前调 /24 抽样精简，缺这三样会 ReferenceError */
    extractRegexVar(rendererScript, /var PRUNE_PER24_DEFAULT = \d+;/),
    extractRegexVar(rendererScript, /var prunePer24 = PRUNE_PER24_DEFAULT;/),
    extractFunction(rendererScript, "slash24Of"),
    extractFunction(rendererScript, "pruneEntriesBySlash24"),
    extractFunction(rendererScript, "parseCleanIpHtml"),
    extractFunction(rendererScript, "cfhubLine"),
    extractFunction(rendererScript, "parseCfhubPools"),
    extractFunction(rendererScript, "parseNirevilV4"),
    extractFunction(rendererScript, "fetchQualityFiles"),
    extractVar(rendererScript, "CLEANIP_GROUP_CARRIER"),
    extractVar(rendererScript, "CFHUB_ISP_CARRIER"),
    ...["LANCELOT_TOP400_URL","LEILAO_TOP_URL","LEILAO_CARRIER_EPS","BCF_MIRROR_URL","UOUIN_URL",
      "VVHAN_V4_URL","VVHAN_V6_URL","LZJ_URL","YXW_HS_URL","YXW_CFIP_URL","IPDB_API_URL",
      "CML090227_BASE","CML090227_EPS","CLEANIP_PAGE_URL","CFHUB_API_URL",
      "NIREVIL_V4_URL"].map((n) => {
      const m = rendererScript.match(new RegExp("var " + n + " = [^;\\n]+;"));
      assert.ok(m, "var " + n + " not found in renderer");
      return m[0];
    }),
    extractFunction(rendererScript, "fetchQualitySource"),
    /* 1.3.16：fetchQualityLive 里新增替换式刷新分支（默认关），缺这三样会 ReferenceError */
    extractRegexVar(rendererScript, /var REFRESH_REPLACE_DEFAULT = false;/),
    extractRegexVar(rendererScript, /var refreshReplace = REFRESH_REPLACE_DEFAULT;/),
    extractFunction(rendererScript, "qualityReplaceDrop"),
    extractFunction(rendererScript, "fetchQualityLive"),
  ];
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

const R = loadRenderer();
function resetPool() {
  R.pool.clear(); R.srcOfIp.clear();
  R.srcStats = freshStats();
  R.busyKey = null; R.srcNotice = null; R.logs = [];
  R.cfState.cidrs = null; R.cfState.fetchedAt = null; R.cfState.loading = false; R.cfState.error = false;
}
function regionDist(entries) {
  const dist = {};
  entries.forEach((e) => { const k = e.region === null ? "null" : e.region; dist[k] = (dist[k] || 0) + 1; });
  return dist;
}
/* vm 沙箱对象与宿主原型不同：deepEqual 跨 realm 误判，先 JSON 归一化（v26 测试同款处理） */
const norm = (v) => JSON.parse(JSON.stringify(v));

/* ---------- ① 内置池 ---------- */

test("1.3.2 内置池：解析 481 行、2 个 .0 网段地址清洗后 479 条、0 无效、0 个 CF", () => {
  assert.equal(typeof R.QUALITY_POOL_TEXT, "string");
  assert.equal(R.QUALITY_POOL_TEXT.split("\n").filter((l) => l.trim()).length, 481);
  const r = R.parsePoolText(R.QUALITY_POOL_TEXT);
  /* 1.3.13：内置快照里 172.64.155.0:443#SG 与 104.18.160.0:443#US 是两个 /24 网段地址，
     按新规则清洗掉（netZero=2），481 行 → 479 条；地区分布各少 1（SG 44→43、US 176→175） */
  assert.equal(r.entries.length, 479);
  assert.equal(r.netZero, 2);
  assert.equal(r.invalid, 0);
  assert.deepEqual(regionDist(r.entries), { null: 203, SG: 43, JP: 19, US: 175, DE: 20, NL: 18, AT: 1 });
  assert.ok(r.entries.every((e) => e.region !== "CF"), "池里一个 CF（中非）都不能有");
  // 两个 Spectrum IP 在池里
  assert.ok(r.entries.some((e) => e.ip === "188.164.248.18"));
  assert.ok(r.entries.some((e) => e.ip === "188.164.248.143"));
});

/* ---------- ② cf.090227 #CF 误读回归 + 归一化 ---------- */

test("1.3.2 cf.090227：原始文本进解析器会误读成 CF（回归用例），归一化后为 null", () => {
  const raw = "1.1.1.1#CF 移动优选\n2.2.2.2#CF 联通优选\n3.3.3.3#CF 电信优选";
  const bad = R.parsePoolText(raw);
  assert.equal(bad.entries.length, 3);
  assert.ok(bad.entries.every((e) => e.region === "CF"), "原始 #CF 标签必须复现出 CF 误读，否则归一化就没有意义");
  // 归一化：按端点重打标签，原 #CF 标签整个丢掉
  assert.equal(R.normalizeCf090227("1.1.1.1#CF 移动优选\n2.2.2.2#CF 移动优选", "CMCC"), "1.1.1.1#CMCC\n2.2.2.2#CMCC");
  assert.equal(R.normalizeCf090227("9.9.9.9#CF 联通优选", "CUCC"), "9.9.9.9#CUCC");
  assert.equal(R.normalizeCf090227("8.8.8.8#CF 电信优选", "CTCC"), "8.8.8.8#CTCC");
  assert.equal(R.normalizeCf090227("garbage line\n1.1.1.1#CF 移动优选", "CMCC"), "1.1.1.1#CMCC");
  const good = R.parsePoolText(R.normalizeCf090227(raw, "CMCC"));
  assert.equal(good.entries.length, 3);
  assert.ok(good.entries.every((e) => e.region === null), "归一化后运营商标签解析为 null（未知地区），不是 CF");
});

/* ---------- ③ DustinWin 标签 ---------- */

test("1.3.2 DustinWin：#CMCC-IPv4_CMLiu_1 这类标签解析为 null", () => {
  const r = R.parsePoolText("1.1.1.1#CMCC-IPv4_CMLiu_1\n2.2.2.2#CUCC-IPv4_CMLiu_1\n3.3.3.3#CTCC-IPv4_CMLiu_1");
  assert.equal(r.entries.length, 3);
  assert.ok(r.entries.every((e) => e.region === null));
  assert.equal(r.invalid, 0);
});

/* ---------- ④ 微测网 HTML ---------- */

const WETEST_HTML = '<table><tr><th>运营商</th><th>优选地址</th><th>机房</th></tr>'
  + '<tr><td>移动</td><td data-label="优选地址">4.4.4.4</td><td>HKG</td></tr>'
  + '<tr><td>联通</td><td data-label="优选地址">5.5.5.5</td><td>SIN</td></tr>'
  + '<tr><td>电信</td><td data-label="优选地址">6.6.6.6</td><td>NRT</td></tr>'
  + '<tr><td>移动</td><td data-label="优选地址">not-an-ip</td><td>HKG</td></tr></table>';

test("1.3.2 微测网：样本 HTML 解析出正确 IP + 运营商标签，无有效 IPv4 的行跳过", () => {
  assert.equal(R.parseWettestHtml(WETEST_HTML), "4.4.4.4#CMCC\n5.5.5.5#CUCC\n6.6.6.6#CTCC");
  const r = R.parsePoolText(R.parseWettestHtml(WETEST_HTML));
  assert.equal(r.entries.length, 3);
  assert.ok(r.entries.every((e) => e.region === null));
  assert.throws(() => R.parseWettestHtml("<table><tr><td>移动</td><td>no ip here</td></tr></table>"), /未解析到任何优选地址/);
  assert.throws(() => R.parseWettestHtml(""), /未解析到任何优选地址/);
});

/* ---------- ⑤ cfyes / vps789 JSON ---------- */

test("1.3.2 CloudFlareYes：样本 JSON 映射 CM/CU/CT，缺 line 的裸 IP 不丢", () => {
  const j = { code: 200, info: [
    { ip: "1.1.1.1", line: "CM", colo: "Default", latency: 10, loss: 0, speed: 5, time: "2026-12-03 16:06" },
    { ip: "2.2.2.2", line: "CU", colo: "Default" },
    { ip: "3.3.3.3", line: "CT", colo: "Default" },
    { ip: "4.4.4.4", line: "XX", colo: "Default" },
    { ip: "999.999.999.999", line: "CM" },
  ] };
  assert.equal(R.cfyesEntries(j), "1.1.1.1#CMCC\n2.2.2.2#CUCC\n3.3.3.3#CTCC\n4.4.4.4");
  const r = R.parsePoolText(R.cfyesEntries(j));
  assert.equal(r.entries.length, 4);
});

test("1.3.2 VPS789：样本 JSON 映射 CT/CU/CM，AllAvg 不打标签", () => {
  const j = { data: {
    CT: [{ ip: "1.1.1.1", createdTime: "2026-11-24" }],
    CU: [{ ip: "2.2.2.2", createdTime: "2026-11-11" }],
    CM: [{ ip: "3.3.3.3", createdTime: "2026-11-14" }],
    AllAvg: [{ ip: "4.4.4.4", createdTime: "2026-12-03" }],
  } };
  assert.equal(R.vps789Entries(j), "1.1.1.1#CTCC\n2.2.2.2#CUCC\n3.3.3.3#CMCC\n4.4.4.4");
  const r = R.parsePoolText(R.vps789Entries(j));
  assert.equal(r.entries.length, 4);
  assert.ok(r.entries.every((e) => e.region === null));
});

/* ---------- ⑥ ipInCidr / isTrueCfIp ---------- */

test("1.3.2 ipInCidr：段内/段外/首尾地址//32//0/非法输入", () => {
  assert.equal(R.ipInCidr("188.164.248.18", "188.164.248.0/24"), true);
  assert.equal(R.ipInCidr("188.164.248.0", "188.164.248.0/24"), true); // 网络地址
  assert.equal(R.ipInCidr("188.164.248.255", "188.164.248.0/24"), true); // 广播地址
  assert.equal(R.ipInCidr("188.164.249.1", "188.164.248.0/24"), false);
  assert.equal(R.ipInCidr("188.164.247.255", "188.164.248.0/24"), false);
  assert.equal(R.ipInCidr("1.2.3.4", "1.2.3.4/32"), true);
  assert.equal(R.ipInCidr("1.2.3.5", "1.2.3.4/32"), false);
  assert.equal(R.ipInCidr("8.8.8.8", "0.0.0.0/0"), true);
  assert.equal(R.ipInCidr("999.1.1.1", "1.0.0.0/8"), false);
  assert.equal(R.ipInCidr("1.1.1.1", "bad"), false);
  assert.equal(R.ipInCidr("1.1.1.1", "1.1.1.0/33"), false);
  assert.equal(R.ipInCidr("1.1.1.1", "1.1.1.0"), false);
});

test("1.3.2 isTrueCfIp：官方段内真、Spectrum 真、8.8.8.8 假；官方段为空时 Spectrum 仍真", () => {
  R.cfState.cidrs = ["104.16.0.0/12", "172.64.0.0/13"];
  assert.equal(R.isTrueCfIp("104.16.0.196"), true);
  assert.equal(R.isTrueCfIp("104.31.255.255"), true);
  assert.equal(R.isTrueCfIp("172.64.144.21"), true);
  assert.equal(R.isTrueCfIp("188.164.248.18"), true); // AS209242，不在 ips-v4 内
  assert.equal(R.isTrueCfIp("188.164.248.143"), true);
  assert.equal(R.isTrueCfIp("8.8.8.8"), false);
  assert.equal(R.isTrueCfIp("1.1.1.1"), false);
  assert.equal(R.isTrueCfIp("not-an-ip"), false);
  R.cfState.cidrs = null;
  assert.equal(R.isTrueCfIp("188.164.248.18"), true);
  assert.equal(R.isTrueCfIp("104.16.0.196"), false); // 没段可对，就不认
  R.cfState.cidrs = null;
});

/* ---------- ⑦ fetchQualityPool ---------- */

test("1.3.2 fetchQualityPool：合并内置 479 条（481 行 - 2 个 .0），状态 ok，来源记 quality", () => {
  resetPool();
  R.fetchQualityPool();
  assert.equal(R.srcStats.quality.status, "ok");
  /* 1.3.13：解析器拦下末段 .0 的网段地址（内置快照里有 104.18.160.0、172.64.155.0），481 → 479 */
  assert.equal(R.srcStats.quality.fetched, 479);
  assert.equal(R.srcStats.quality.added, 479);
  assert.equal(R.srcStats.quality.invalid, 0);
  assert.equal(R.pool.size, 479);
  assert.equal(R.srcOfIp.get("104.16.0.196"), "quality");
  assert.equal(R.pool.get("104.16.0.196").region, null); // #CTCC 标签归入未知地区
  assert.ok(R.pool.has("188.164.248.18")); // Spectrum IP 也在内置池里（不过滤内置池）
  resetPool();
});

/* ---------- mock fetch 下的 fetchQualityLive ---------- */

function mockFetchAllSuccess() {
  const calls = [];
  const bodies = {
    dustinwinCmcc: "1.1.1.1#CMCC-IPv4_CMLiu_1\n1.1.1.2#CMCC-IPv4_CMLiu_1\n",
    dustinwinCucc: "2.2.2.2#CUCC-IPv4_CMLiu_1\n",
    dustinwinCtcc: "3.3.3.3#CTCC-IPv4_CMLiu_1\n8.8.8.8#CTCC-IPv4_CMLiu_2\n",
    cf090227Cmcc: "10.0.0.1#CF 移动优选\n10.0.0.2#CF 移动优选\n",
    cf090227Cu: "10.0.0.3#CF 联通优选\n",
    cf090227Ct: "10.0.0.4#CF 电信优选\n",
  };
  const cfyesJson = JSON.stringify({ code: 200, info: [
    { ip: "7.7.7.7", line: "CM", colo: "Default" },
    { ip: "7.7.7.8", line: "CU", colo: "Default" },
    { ip: "188.164.248.18", line: "CT", colo: "Default" },
  ] });
  const vps789Json = JSON.stringify({ data: {
    CT: [{ ip: "9.9.9.9", createdTime: "2026-11-24" }],
    CU: [{ ip: "9.9.9.10", createdTime: "2026-11-11" }],
    CM: [{ ip: "9.9.9.11", createdTime: "2026-11-14" }],
    AllAvg: [{ ip: "9.9.9.12", createdTime: "2026-12-03" }],
  } });
  const impl = async (url, options) => {
    calls.push({ url, options });
    if (url.includes("DustinWin/BestCF")) {
      if (url.includes("cmcc-ip.txt")) return { ok: true, text: async () => bodies.dustinwinCmcc };
      if (url.includes("cucc-ip.txt")) return { ok: true, text: async () => bodies.dustinwinCucc };
      if (url.includes("ctcc-ip.txt")) return { ok: true, text: async () => bodies.dustinwinCtcc };
    }
    if (url.includes("wetest.vip") || url.includes("allorigins.win")) return { ok: true, text: async () => WETEST_HTML };
    if (url.includes("api.hostmonit.com")) return { ok: true, text: async () => cfyesJson };
    if (url.includes("vps789.com")) return { ok: true, text: async () => vps789Json };
    if (url.includes("cf.090227.xyz/cmcc")) return { ok: true, text: async () => bodies.cf090227Cmcc };
    if (url.includes("cf.090227.xyz/cu")) return { ok: true, text: async () => bodies.cf090227Cu };
    if (url.includes("cf.090227.xyz/ct")) return { ok: true, text: async () => bodies.cf090227Ct };
    /* 1.3.11 新增的两个源：这个用例只验原来 5 个源的合并/过滤口径，所以让新源各回一条
       已有的重复 IP（真解析在 test/v1311-sources.test.js 里单独测）。
       1.3.12 起不能再回空正文——yilovezy 四文件全 200 却 0 条有效条目会按失败抛错（P3） */
    if (url.includes("liaowan001/cf-best-ip")) return { ok: true, text: async () => "1.1.1.1:443#CleanIP优选 | 电信 | 48ms\n" };
    /* 注意 fetchChain 先试 jsDelivr 镜像（.../@main/...），所以按仓库名 + 文件名匹配 */
    if (url.includes("yilovezy/cf-best-ipv6") && url.includes("best_ips.txt")) return { ok: true, text: async () => "1.1.1.2:443#EDU-v4-HKG-13.9MB\n" };
    if (url.includes("yilovezy/cf-best-ipv6")) return { ok: true, text: async () => "" };
    return { ok: false, status: 404, text: async () => "" };
  };
  impl.calls = calls;
  return impl;
}

const LIVE_CIDRS = ["1.1.1.0/24", "2.2.2.0/24", "3.3.3.0/24", "4.4.4.0/24", "5.5.5.0/24",
  "6.6.6.0/24", "7.7.7.0/24", "9.9.9.0/24", "10.0.0.0/24"];

/* 1.3.13：下面四个用例只验 1.3.2 时期 7 个源的合并 / 过滤口径。新接的 12 个源与 /24 精简
   由 test/v1313-sources-prune.test.js 单独覆盖；这里把源表截到 7 个、精简关掉，
   合并数才是这批用例写好的原始条数。 */
function onlyLegacySources() {
  const saved = R.QUALITY_SOURCES;
  R.QUALITY_SOURCES = saved.slice(0, 7);
  R.prunePer24 = 0;
  return () => { R.QUALITY_SOURCES = saved; R.prunePer24 = 2; };
}

test("1.3.2 fetchQualityLive 全成功：合并数正确，8.8.8.8 被段过滤，Spectrum IP 保留", async () => {
  resetPool();
  const restoreSources = onlyLegacySources();
  R.cfState.cidrs = LIVE_CIDRS.slice();
  const impl = mockFetchAllSuccess();
  R.fetch = impl;
  await R.fetchQualityLive();
  // 原 5 源解析总数 5+3+3+4+4=19，过滤掉 8.8.8.8 一个（留 18）；新增两源各回一条重复 IP（20 条、仍 18 个）
  assert.equal(R.srcStats.quality.status, "ok");
  assert.equal(R.srcStats.quality.fetched, 20);
  assert.equal(R.srcStats.quality.added, 18);
  assert.equal(R.pool.size, 18);
  assert.ok(!R.pool.has("8.8.8.8"), "不在真 CF 段内的 8.8.8.8 必须被过滤掉");
  assert.ok(R.pool.has("188.164.248.18"), "Spectrum IP 按 AS209242 保留");
  assert.ok(R.pool.has("10.0.0.1"), "cf.090227 归一化后的 IP 在池里");
  assert.equal(R.srcOfIp.get("7.7.7.7"), "quality");
  assert.ok(!String(R.srcNotice).includes("官方段未拉到"), R.srcNotice);
  const logText = R.logs.map((l) => l.msg).join("\n");
  assert.ok(logText.includes("优质 IP 库 BestCF 分运营商榜 (DustinWin)：获得 5 个，段过滤掉 1 个"), logText);
  assert.ok(logText.includes("优质 IP 库 微测网 (wetest.vip)：获得 3 个"), logText);
  assert.ok(logText.includes("优质 IP 库 CloudFlareYes (HostMonit)：获得 3 个"), logText);
  assert.ok(logText.includes("优质 IP 库 VPS789 开放 API：获得 4 个"), logText);
  assert.ok(logText.includes("优质 IP 库 cf.090227.xyz 三网端点：获得 4 个"), logText);
  assert.ok(logText.includes("优质 IP 库 VPS789 数据时间：最早 2026-11-11，最晚 2026-12-03"), logText);
  restoreSources();
  resetPool();
});

test("1.3.2 fetchQualityLive：cfyes POST 发了正确 body（key iDetkOys）", async () => {
  resetPool();
  const restoreSources = onlyLegacySources();
  R.cfState.cidrs = LIVE_CIDRS.slice();
  const impl = mockFetchAllSuccess();
  R.fetch = impl;
  await R.fetchQualityLive();
  const post = impl.calls.find((c) => c.url.includes("api.hostmonit.com"));
  assert.ok(post, "必须调过 hostmonit");
  assert.equal(post.options.method, "POST");
  assert.equal(post.options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(post.options.body), { key: "iDetkOys" });
  restoreSources();
  resetPool();
});

test("1.3.2 fetchQualityLive：单源失败记 partial，其余照常合并", async () => {
  resetPool();
  const restoreSources = onlyLegacySources();
  R.cfState.cidrs = LIVE_CIDRS.slice();
  const impl = mockFetchAllSuccess();
  R.fetch = async (url, options) => {
    if (url.includes("wetest.vip") || url.includes("allorigins.win")) {
      return { ok: false, status: 500, text: async () => "" }; // 微测网直连 + 中转都失败
    }
    return impl(url, options);
  };
  await R.fetchQualityLive();
  assert.equal(R.srcStats.quality.status, "partial");
  // 原 5 源解析总数 19-3=16，过滤 8.8.8.8（留 15）；新增两源各一条重复 IP → 17 条、仍 15 个
  assert.equal(R.srcStats.quality.fetched, 17);
  assert.equal(R.pool.size, 15);
  assert.ok(!R.pool.has("4.4.4.4"), "失败的微测网 IP 不应进池");
  assert.ok(R.pool.has("1.1.1.1"), "其他源照常合并");
  assert.ok(String(R.srcNotice).includes("微测网"), R.srcNotice);
  assert.ok(R.logs.some((l) => l.msg.includes("微测网") && l.msg.includes("拉取失败")));
  restoreSources();
  resetPool();
});

test("1.3.2 fetchQualityLive：官方段拉不到时不过滤、照常合并，状态文案注明", async () => {
  resetPool();
  const restoreSources = onlyLegacySources();
  R.cfState.cidrs = null;
  const impl = mockFetchAllSuccess();
  R.fetch = async (url, options) => {
    if (url.includes("cloudflare.com/ips-v4") || url.includes("allorigins.win") || url.includes("XIU2")) {
      return { ok: false, status: 500, text: async () => "" }; // 官方段三跳全失败
    }
    return impl(url, options);
  };
  await R.fetchQualityLive();
  assert.equal(R.srcStats.quality.fetched, 21); // 不过滤，全量合并（原 19 + 新源两条重复 IP）
  assert.equal(R.pool.size, 19);
  assert.ok(R.pool.has("8.8.8.8"), "不过滤时 8.8.8.8 也照常进池");
  assert.ok(String(R.srcNotice).includes("官方段未拉到，本次不过滤"), R.srcNotice);
  assert.ok(R.logs.some((l) => l.msg.includes("官方段未拉到，本次不过滤")));
  restoreSources();
  resetPool();
});

/* ---------- refreshLibrary 返回 promise ---------- */

test("1.3.2 refreshLibrary：返回 promise，成功 resolve 到 cidrs，失败 resolve null", async () => {
  resetPool();
  R.fetch = async () => ({ ok: true, text: async () => "1.2.3.0/24\n104.16.0.0/12\nbad-line\n" });
  const cidrs = await R.refreshLibrary();
  assert.deepEqual(norm(cidrs), ["1.2.3.0/24", "104.16.0.0/12"]);
  assert.deepEqual(norm(R.cfState.cidrs), ["1.2.3.0/24", "104.16.0.0/12"]);
  assert.equal(R.cfState.error, false);
  // 失败路径
  resetPool();
  R.fetch = async () => { throw new Error("boom"); };
  const none = await R.refreshLibrary();
  assert.equal(none, null);
  assert.equal(R.cfState.error, true);
  assert.equal(R.cfState.cidrs, null);
  resetPool();
});

test("1.3.2 ensureCfPrefixes：已有直接用；否则等 refreshLibrary；拿不到返回 null", async () => {
  resetPool();
  R.cfState.cidrs = ["1.0.0.0/8"];
  assert.deepEqual(norm(await R.ensureCfPrefixes()), ["1.0.0.0/8"]);
  resetPool();
  R.fetch = async () => ({ ok: true, text: async () => "2.0.0.0/8\n" });
  assert.deepEqual(norm(await R.ensureCfPrefixes()), ["2.0.0.0/8"]);
  resetPool();
  R.fetch = async () => { throw new Error("boom"); };
  assert.equal(await R.ensureCfPrefixes(), null);
  resetPool();
});

/* ---------- ⑧ 版本与接线断言 ---------- */

test("版本跟随：徽标 1.3.16 · 基于网页版 v37；package.json 1.3.16；接线齐全", () => {
  assert.ok(rendererHtml.includes(VH.badge));
  assert.equal(JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version, VH.pkgVersion);
  // QUALITY_SOURCES：1.3.11 起 7 个源（新增 liaowan / yilovezy），key 与 label 按规约
  const keys = norm(R.QUALITY_SOURCES.map((s) => s.key));
  assert.deepEqual(keys.slice(0, 7), ["dustinwin", "wetest", "cfyes", "vps789", "cf090227", "liaowan", "yilovezy"]);
  assert.equal(R.QUALITY_SOURCES[0].label, "BestCF 分运营商榜 (DustinWin)");
  assert.equal(R.QUALITY_SOURCES[1].label, "微测网 (wetest.vip)");
  assert.equal(R.QUALITY_SOURCES[2].label, "CloudFlareYes (HostMonit)");
  assert.equal(R.QUALITY_SOURCES[3].label, "VPS789 开放 API");
  assert.equal(R.QUALITY_SOURCES[4].label, "cf.090227.xyz 三网端点");
  assert.equal(R.QUALITY_SOURCES[5].label, "三网优选 (liaowan001)");
  assert.equal(R.QUALITY_SOURCES[6].label, "CF 优选 v6 (yilovezy)");
  assert.equal(keys.length, 18); /* 1.3.13 新增 12 个源、1.3.15 移除 joname1 v6；清单由 v1313 测试锁定 */
  assert.deepEqual(norm(R.CF_SPECTRUM_CIDRS), ["188.164.248.0/24"]);
  // PANEL_TABS / SRC_META / STAT_ROWS 接线
  assert.ok(rendererHtml.includes('{kind:"quality", label:"优质 IP 库"}'));
  assert.ok(rendererHtml.includes('quality:{title:"优质 IP 库", sub:"481 内置 + 18 个实时源 · /24 精简", color:"#e879f9", bg:"rgba(232,121,249,.15)"'));
  assert.ok(rendererHtml.includes("quality:true"));
  assert.ok(rendererHtml.includes('{key:"quality", label:"优质 IP 库"}'));
  // 面板：五点说明 + 两个按钮
  assert.ok(rendererHtml.includes("合并内置 481 个"));
  assert.ok(rendererHtml.includes("拉取实时源并合并"));
  assert.ok(rendererHtml.includes('id="btnQualityPool"'));
  assert.ok(rendererHtml.includes('id="btnQualityLive"'));
  assert.ok(rendererHtml.includes("内置 481 行是 2026-12-04 的静态快照"));
  assert.ok(rendererHtml.includes("运营商标签（CTCC / CUCC / CMCC）是来源方自测分组"));
  assert.ok(rendererHtml.includes("CloudFlareYes 的 key 是公开共享 key"));
  assert.ok(rendererHtml.includes("VPS789 三线数据部分陈旧（最旧 2026-08-03）"));
  assert.ok(rendererHtml.includes("188.164.248.18、188.164.248.143"));
  assert.ok(rendererHtml.includes("先跑 trace 看机房再用"));
  // 根目录副本与渲染器一致（由发布流程保证，这里只断言关键行在两份里都有）
  const rootHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.ok(rootHtml.includes(VH.badge));
  assert.ok(rootHtml.includes("优质 IP 库"));
});
