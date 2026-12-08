/**
 * test/v1313-sources-prune.test.js — 1.3.13 起的源接入与 /24 精简用例
 * 「接入 v6 池 11 项新源 + IP 库精简去重」
 *（1.3.15 评审顺手清理：文件头不再锁死历史版本号，版本断言跟当前版本走；源个数不写死）
 *
 * 覆盖（对应交付 brief 的三节）：
 *  ① CleanIP 分列解析：只取「电信 / 联通 / 移动 / IPv6」，严格跳过「全网」分组；
 *  ② cfhub：只取 published === true 的池（跳过 other 与 national v4），标签拼 cfhub-<isp>-v<family>，
 *     运营商标签按 isp 落 CTCC/CUCC/CMCC，median_ms 不参与任何计算；
 *  ③ NiREvil v4：只取 ip + colo，8.6.112.47 这类段外地址被 isTrueCfIp 拦下；
 *  ④ `.0` 网段地址清洗：解析阶段与 addToPool 两道都拦，重复行只留一条；
 *  ⑤ 按 /24 抽样精简：默认每段 2 个、优先多源交叉 / 带分线标签、IPv6 全保留、可关闭全量；
 *  ⑥ invalid 统计不再被速度 / 域名 / 更新标记 / 版本号污染，真无效 IP 仍计数；
 *  ⑦ 11 项新源的拉取分支：真实样本 fixture 解析 + 单文件失败不中断 + 全失败抛错；
 *  ⑧ 接线与版本：实时源清单、URL 常量、面板文案（ECH 1034 / 73.3% / 全网 / cfhub median）、
 *     精简开关与持久化、当前三端版本，以及「不接」的源一处都不许出现；
 *  ⑨ 实拉抽测：设 YX_LIVE=1 才跑（CI 保持离线），本地用它验证上游真实格式没变。
 *
 * 渲染器函数从交付文件原样抽出（与 v1311 / v1312 同一套路）。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const HTML_PATH = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML_PATH = path.join(ROOT, "index.html");
const PKG_PATH = path.join(ROOT, "package.json");
const LOCK_PATH = path.join(ROOT, "package-lock.json");
const README_PATH = path.join(ROOT, "README.md");
const SYNC_PATH = path.join(ROOT, "SYNC-RULES.md");
const UPDATES_PATH = path.join(ROOT, "updates.json");
const WEB_PATH = require("../config").paths.webHtml;
const ANDROID_GRADLE = path.join(ROOT, "android-app", "android", "app", "build.gradle");
const ANDROID_PKG = path.join(ROOT, "android-app", "package.json");

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const webHtml = fs.readFileSync(WEB_PATH, "utf8");
const webScript = webHtml.match(/<script>([\s\S]*?)<\/script>/)[1];

/* ---------------- 抽取工具（与既有用例一致） ---------------- */

function extractFunction(src, name) {
  const m = new RegExp("function " + name + "\\s*\\(").exec(src);
  assert.ok(m, "function " + name + " not found");
  const i = src.indexOf("{", m.index);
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
function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, "block start not found: " + startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, "block end not found: " + endMarker);
  return src.slice(a, b + endMarker.length);
}
function extractVar(src, name) {
  const re = new RegExp("var " + name + "\\s*=\\s*\\{");
  const m = re.exec(src);
  assert.ok(m, "var " + name + " not found");
  const i = src.indexOf("{", m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(m.index, j + 1);
    }
  }
  throw new Error("unbalanced var " + name);
}
function extractArrayVar(src, name) {
  const re = new RegExp("var " + name + "\\s*=\\s*\\[");
  const m = re.exec(src);
  assert.ok(m, "var " + name + " not found");
  const i = src.indexOf("[", m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "[") depth++;
    else if (src[j] === "]") {
      depth--;
      if (depth === 0) return src.slice(m.index, j + 1);
    }
  }
  throw new Error("unbalanced var " + name);
}
function extractLine(src, re, label) {
  const m = re.exec(src);
  assert.ok(m, "line not found: " + label);
  return m[0];
}

const PARSE_START = "/* 解析列表文本：纯 IP、IP:端口#地区、CIDR 段、中文名";
const PARSE_END = "  return {entries:entries, cidrs:cidrs, invalid:invalid, invalidV6:invalidV6, netZero:netZero};\n}";

const URL_VARS = [
  "LANCELOT_TOP400_URL", "LEILAO_TOP_URL", "LEILAO_CARRIER_EPS", "BCF_MIRROR_URL",
  "UOUIN_URL", "VVHAN_V4_URL", "VVHAN_V6_URL", "LZJ_URL", "YXW_HS_URL", "YXW_CFIP_URL",
  "IPDB_API_URL", "CML090227_BASE", "CML090227_EPS", "CLEANIP_PAGE_URL",
  "CFHUB_API_URL", "NIREVIL_V4_URL",
];

/* ---------------- 沙箱 ---------------- */

function loadRenderer(src) {
  const sandbox = {
    window: {},
    pool: new Map(),
    srcOfIp: new Map(),
    srcStats: { quality: freshStats() },
    cfState: { cidrs: null, fetchedAt: null, loading: false, error: false },
    busyKey: null,
    srcNotice: null,
    logs: [],
    log: function (msg, level) { sandbox.logs.push({ msg: msg, level: level }); },
    fetch: async () => { throw new Error("fetch stub not set"); },
    AbortController, URL, setTimeout, clearTimeout, console,
    /* 渲染层依赖打桩：这里只验拉取 / 解析 / 精简 / 合并口径 */
    renderSources: () => {}, renderRegions: () => {}, renderPoolText: () => {},
    markSrcSub: (key, sub, ok, err) => {
      const st = sandbox.srcStats[key] || (sandbox.srcStats[key] = freshStats());
      st.subs = st.subs || {};
      st.subs[sub] = { lastOkAt: ok ? new Date() : null, lastError: ok ? null : (err || "拉取失败"), lastErrorAt: ok ? null : new Date() };
    },
  };
  const pieces = [
    extractVar(src, "CARRIER_TAG_INFO"),
    extractFunction(src, "carrierTagOf"),
    extractFunction(src, "isIPv4"),
    extractFunction(src, "jsonPoolItems"),
    extractBlock(src, PARSE_START, PARSE_END),
    extractArrayVar(src, "CF_IPS6_CIDRS"),
    extractArrayVar(src, "CF_SPECTRUM_CIDRS"),
    extractFunction(src, "ipToInt"),
    extractFunction(src, "intToIp"),
    extractFunction(src, "ipInCidr"),
    extractFunction(src, "ipv6ToHex"),
    extractFunction(src, "ipv6InCidr"),
    extractFunction(src, "isTrueCfIp"),
    extractArrayVar(src, "QUALITY_SOURCES"),
    extractVar(src, "QUALITY_UPSTREAM_GROUPS"),
    extractFunction(src, "qualityUpstreamOf"),
    extractVar(src, "CLEANIP_GROUP_CARRIER"),
    extractFunction(src, "parseCleanIpHtml"),
    extractVar(src, "CFHUB_ISP_CARRIER"),
    extractFunction(src, "cfhubLine"),
    extractFunction(src, "parseCfhubPools"),
    extractFunction(src, "parseNirevilV4"),
    extractLine(src, /var PRUNE_PER24_DEFAULT = \d+;/, "PRUNE_PER24_DEFAULT"),
    extractLine(src, /var prunePer24 = PRUNE_PER24_DEFAULT;/, "prunePer24"),
    extractFunction(src, "slash24Of"),
    extractFunction(src, "pruneEntriesBySlash24"),
    extractFunction(src, "normalizeCf090227"),
    extractFunction(src, "addToPool"),
    extractFunction(src, "mergeEntries"),
    extractFunction(src, "sleep"),
    extractFunction(src, "outboundUrlError"),
    extractFunction(src, "fetchWithTimeout"),
    extractFunction(src, "fetchWithRetry"),
    extractFunction(src, "fetchChain"),
    extractFunction(src, "ghMirror"),
    extractFunction(src, "fetchQualityFiles"),
    extractFunction(src, "fetchQualitySource"),
    ...URL_VARS.map((n) => extractLine(src, new RegExp("var " + n + " = [^;\\n]+;"), n)),
  ];
  vm.createContext(sandbox);
  sandbox.detectRegion = () => null;
  sandbox.lineRegionHint = () => null;
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}
function freshStats() {
  return { fetched: 0, added: 0, dup: 0, invalid: 0, status: null, updated: null, pool_count: 0, lastOkAt: null, lastError: null, lastErrorAt: null, subs: {} };
}

const D = loadRenderer(rendererScript);
const W = loadRenderer(webScript);

/* ================= ① CleanIP 分列解析 ================= */

/* 结构照 cleanip.io/cf-best-ip 实测：每张卡 `<div class="node-card ...">`，卡头 badge-isp 标分组，
   地址在 title="复制 IP" 的 span 里 */
function cleanCard(group, cls, ip) {
  return '<div class="node-card p-3 border" data-v-c959b041><div class="flex items-center justify-between">'
    + '<div class="flex items-center gap-2"><span class="badge-isp squircle ' + cls + '" data-v-c959b041>' + group + '</span><!----></div>'
    + '<div class="flex items-center gap-1.5 text-xs font-mono"><span class="latency-pill">49ms</span>'
    + '<span class="speed-pill">0.5 mb/s</span></div></div>'
    + '<div class="flex items-center justify-between bg-[var(--color-card)] p-2"><span class="font-mono text-sm" title="复制 IP" data-v-c959b041>'
    + ip + '</span><div class="flex items-center gap-1"><button type="button" class="btn-mini-copy" title="复制 IP">copy</button></div></div></div>';
}
const CLEANIP_HTML = '<section class="section-cleanip"><div class="grid grid-cols-1 md:grid-cols-2 gap-3"><!--[-->'
  + cleanCard("全网", "badge-isp--all", "172.64.229.238")
  + cleanCard("全网", "badge-isp--all", "8.6.112.47")
  + cleanCard("电信", "badge-isp--telecom", "104.16.116.131")
  + cleanCard("电信", "badge-isp--telecom", "104.18.166.83")
  + cleanCard("联通", "badge-isp--unicom", "104.17.141.164")
  + cleanCard("移动", "badge-isp--mobile", "162.159.128.90")
  + cleanCard("IPv6", "badge-isp--ipv6", "2606:4700:8d72:5fdd:7d7c:b926:e095:eb7f")
  + '<!--]--></div></section>';

test("1.3.13 CleanIP：只取电信 / 联通 / 移动 / IPv6 四个分列，严格跳过「全网」", () => {
  const r = D.parseCleanIpHtml(CLEANIP_HTML);
  const ips = r.entries.map((e) => e.ip);
  assert.deepEqual(Array.from(ips), ["104.16.116.131", "104.18.166.83", "104.17.141.164", "162.159.128.90",
    "2606:4700:8d72:5fdd:7d7c:b926:e095:eb7f"]);
  assert.ok(!ips.includes("172.64.229.238"), "「全网」分组的地址一个都不能进");
  assert.ok(!ips.includes("8.6.112.47"), "「全网」里混的非 CF 云厂商 IP 更不能进");
  assert.equal(r.skipped, 2, "跳过的两张「全网」卡要计数");
});

test("1.3.13 CleanIP：运营商标签按分组落 CTCC / CUCC / CMCC，IPv6 分组不打三网标签", () => {
  const r = D.parseCleanIpHtml(CLEANIP_HTML);
  const by = Object.fromEntries(r.entries.map((e) => [e.ip, e]));
  assert.equal(by["104.16.116.131"].carrier, "CTCC");
  assert.equal(by["104.17.141.164"].carrier, "CUCC");
  assert.equal(by["162.159.128.90"].carrier, "CMCC");
  assert.equal(by["2606:4700:8d72:5fdd:7d7c:b926:e095:eb7f"].carrier, null);
  assert.ok(by["2606:4700:8d72:5fdd:7d7c:b926:e095:eb7f"].ip.includes(":"), "IPv6 分组收的是 v6");
});

test("1.3.13 CleanIP：页面结构变了（一张卡都解析不到）按失败抛错，不静默返回空", () => {
  assert.throws(() => D.parseCleanIpHtml("<html><body>改版了</body></html>"), /CleanIP：未解析到任何分列精选地址/);
});

test("1.3.13 CleanIP 分列子集仍过真 CF 段过滤（8.6.112.47 这类段外地址在段过滤那层被拦）", () => {
  D.cfState.cidrs = ["104.16.0.0/13", "162.158.0.0/15", "172.64.0.0/13"];
  assert.equal(D.isTrueCfIp("104.16.116.131"), true);
  assert.equal(D.isTrueCfIp("8.6.112.47"), false, "AS13335 但不在官方 15 段内，不可作优选端点");
  D.cfState.cidrs = null;
});

/* ================= ② cfhub ================= */

const CFHUB_JSON = {
  updated_at: "2026-12-06T00:31:00+08:00",
  pools: [
    { isp: "national", name: "全国", family: 4, published: true, median_ms: 695,
      ips: [{ ip: "162.159.135.234", median_ms: 695, votes: 28 }], probers: 119 },
    { isp: "national", name: "全国", family: 6, published: true, median_ms: 954,
      ips: [{ ip: "2606:4700:20::681a:53c", median_ms: 954, votes: 31 }], probers: 119 },
    { isp: "chinanet", name: "电信", family: 4, published: true, median_ms: 305,
      ips: [{ ip: "172.64.229.36", median_ms: 305, votes: 19 }], probers: 118 },
    { isp: "chinanet", name: "电信", family: 6, published: true, median_ms: 900,
      ips: [{ ip: "2606:4700:3031::6815:799", median_ms: 900, votes: 21 }], probers: 118 },
    { isp: "unicom", name: "联通", family: 4, published: true, median_ms: 637,
      ips: [{ ip: "104.18.1.1", median_ms: 637, votes: 12 }], probers: 118 },
    { isp: "cmcc", name: "移动", family: 4, published: false, reason: "探针之间没有至少 2 个多数一致的 IP", ips: [] },
    { isp: "cmcc", name: "移动", family: 6, published: true, median_ms: 800,
      ips: [{ ip: "2606:4700:5a:6539::1", median_ms: 800, votes: 9 }], probers: 40 },
    { isp: "cernet", name: "教育网", family: 4, published: true, median_ms: 700,
      ips: [{ ip: "104.18.2.2", median_ms: 700, votes: 5 }], probers: 4 },
    { isp: "cloud", name: "国内云厂商", family: 4, published: true, median_ms: 650,
      ips: [{ ip: "104.18.3.3", median_ms: 650, votes: 6 }], probers: 20 },
    { isp: "other", name: "其他", family: 6, published: true, reason: "境外线路不单独分池",
      ips: [{ ip: "2606:4700:99::1", median_ms: 2000, votes: 3 }] },
  ],
};

test("1.3.13 cfhub：只取 published=true，跳过 other 与 national v4（哪怕 published 变 true）", () => {
  const r = D.parseCfhubPools(CFHUB_JSON);
  const ips = r.entries.map((e) => e.ip);
  assert.ok(ips.includes("172.64.229.36"), "电信 v4 池首位那个 near miss 要进来");
  assert.ok(ips.includes("2606:4700:3031::6815:799"));
  assert.ok(ips.includes("2606:4700:20::681a:53c"), "national v6 是 published=true，按规则取");
  assert.ok(!ips.includes("162.159.135.234"), "national v4 明示不取（跨线混合池）");
  assert.ok(!ips.includes("2606:4700:99::1"), "other（境外 / 其他网络）不取");
  assert.ok(!ips.includes("1.1.1.1"));
});

test("1.3.13 cfhub：标签拼 IP#cfhub-<isp>-v<family>，运营商标签按 isp 落三网", () => {
  const r = D.parseCfhubPools(CFHUB_JSON);
  const by = Object.fromEntries(r.entries.map((e) => [e.ip, e]));
  assert.equal(by["172.64.229.36"].carrier, "CTCC");
  assert.equal(by["104.18.1.1"].carrier, "CUCC");
  assert.equal(by["2606:4700:5a:6539::1"].carrier, "CMCC");
  assert.equal(by["104.18.2.2"].carrier, null, "cernet 不是三网之一，不打标签");
  assert.equal(by["104.18.3.3"].carrier, null, "cloud 不打标签");
  /* 标签本身走 cfhubLine 拼，形态由这个纯函数锁定 */
  assert.equal(D.cfhubLine("chinanet", 4, "172.64.229.36"), "172.64.229.36#cfhub-chinanet-v4");
  assert.equal(D.cfhubLine("unicom", 6, "2606:4700::1"), "2606:4700::1#cfhub-unicom-v6");
});

test("1.3.13 cfhub：median_ms 只作跨线参考，不进条目、不参与任何排序字段", () => {
  const r = D.parseCfhubPools(CFHUB_JSON);
  r.entries.forEach((e) => {
    assert.deepEqual(Array.from(Object.keys(e)).sort(), ["carrier", "ip", "port", "region"],
      "条目只留 ip / region / port / carrier——把 median_ms 带进条目就等于拿它当本线延迟");
  });
});

test("1.3.13 cfhub：返回结构里没有 pools 直接抛错", () => {
  assert.throws(() => D.parseCfhubPools({ ok: true }), /cfhub：返回结构里没有 pools 数组/);
});

/* ================= ③ NiREvil v4 ================= */

const NIREVIL_JSON = [
  { colo: "LAX", ip: "104.17.121.47", latency: 81, line: "CF", loss: 0, node: "NETCUP", speed: 0 },
  { colo: "LAX", ip: "8.6.112.47", latency: 82, line: "CF", loss: 0, node: "NETCUP", speed: 0 },
  { colo: "Default", ip: "172.64.229.36", latency: 0, line: "CF", loss: 0, node: "", speed: 0 },
];

test("1.3.13 NiREvil v4：ip + colo 拼标签，colo 是占位 \"Default\" 时只留 IP", () => {
  const r = D.parseNirevilV4(NIREVIL_JSON);
  assert.equal(r.entries.length, 3);
  const ips = r.entries.map((e) => e.ip);
  assert.ok(ips.includes("104.17.121.47"));
  assert.ok(ips.includes("8.6.112.47"), "解析阶段不过滤段，交给 isTrueCfIp");
});

test("1.3.13 NiREvil v4：8.6.112.47 被 isTrueCfIp 拦下（段外地址不进真 CF 集合）", () => {
  D.cfState.cidrs = ["104.16.0.0/13", "172.64.0.0/13"];
  assert.equal(D.isTrueCfIp("104.17.121.47"), true);
  assert.equal(D.isTrueCfIp("8.6.112.47"), false);
  D.cfState.cidrs = null;
});

test("1.3.13 NiREvil v4：返回不是数组就抛错", () => {
  assert.throws(() => D.parseNirevilV4({ ips: [] }), /NiREvil：返回不是数组/);
});

/* ================= ④ .0 网段地址清洗 ================= */

test("1.3.13 parsePoolText：IPv4 末段 .0 的网段地址拦下并计 netZero（带端口 / 带标签都拦）", () => {
  const r = D.parsePoolText([
    "172.64.229.0",
    "172.64.229.0:443",
    "104.18.160.0:443#US",
    "172.64.229.36:443#CTCC",
  ].join("\n"));
  assert.deepEqual(Array.from(r.entries.map((e) => e.ip)), ["172.64.229.36"]);
  assert.equal(r.netZero, 3);
  assert.equal(r.invalid, 0, ".0 不是「无效 IP」，不能混进 invalid 统计");
});

test("1.3.13 parsePoolText：重复行只留一条（同一 IP 多标签也只留第一条）", () => {
  const r = D.parsePoolText("162.159.160.235:443#联通\n162.159.160.235:443#移动\n172.64.229.36");
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].carrier, "CUCC", "先出现的那条标签优先");
});

test("1.3.13 addToPool：外部条目（JSON / CSV / 手输）里的 .0 也进不来，计 netZero", () => {
  D.pool.clear(); D.srcOfIp.clear();
  const res = D.addToPool([
    { ip: "172.64.229.0", region: null, port: null },
    { ip: "104.19.0.0", region: "US", port: 443 },
    { ip: "104.19.0.8", region: "US", port: 443 },
  ], "quality");
  assert.equal(res.added, 1);
  assert.equal(res.netZero, 2);
  assert.ok(D.pool.has("104.19.0.8"));
  assert.ok(!D.pool.has("172.64.229.0"));
  D.pool.clear(); D.srcOfIp.clear();
});

/* ================= ⑤ /24 抽样精简 ================= */

const PRUNE_SAMPLE = [
  { ip: "104.16.1.1", src: "a" },
  { ip: "104.16.1.2", src: "a" },
  { ip: "104.16.1.3", src: "a" },
  { ip: "104.16.1.9", src: "a", carrier: "CTCC" },   /* 带分线标签 → 优先 */
  { ip: "104.16.2.1", src: "a" },
  { ip: "104.16.2.2", src: "a" },
  { ip: "104.16.2.3", src: "b" },
  { ip: "104.16.2.3", src: "c" },                     /* 多源交叉 → 优先 */
  { ip: "2606:4700::1", src: "a" },
  { ip: "2606:4700::2", src: "a" },
];

test("1.3.13 /24 精简：每个网段最多 2 个（默认口径），其余按打分淘汰", () => {
  const r = D.pruneEntriesBySlash24(PRUNE_SAMPLE, 2);
  const v4 = r.entries.filter((e) => e.ip.indexOf(":") < 0).map((e) => e.ip);
  assert.equal(v4.length, 4, "两个 /24 各留 2 个");
  assert.ok(v4.includes("104.16.1.9"), "带 CTCC 分线标签的 1.9 必须留下");
  assert.ok(v4.includes("104.16.2.3"), "被两个源同时报到的 2.3 必须留下");
  assert.equal(r.per24, 2);
  assert.equal(r.before, 10);
  assert.equal(r.kept, 6, "4 个 v4 + 2 个 v6");
  assert.equal(r.dropped, 4);
});

test("1.3.13 /24 精简：IPv6 一条不删（数量本就精干）", () => {
  const r = D.pruneEntriesBySlash24(PRUNE_SAMPLE, 1);
  const v6 = r.entries.filter((e) => e.ip.indexOf(":") >= 0).map((e) => e.ip);
  assert.deepEqual(Array.from(v6), ["2606:4700::1", "2606:4700::2"]);
});

test("1.3.13 /24 精简：per24=0 关闭、返回全量；1 = 每段只留分数最高的那个", () => {
  const off = D.pruneEntriesBySlash24(PRUNE_SAMPLE, 0);
  assert.equal(off.entries.length, PRUNE_SAMPLE.length);
  assert.equal(off.per24, 0);
  assert.equal(off.dropped, 0);
  const one = D.pruneEntriesBySlash24(PRUNE_SAMPLE, 1);
  const v4 = one.entries.filter((e) => e.ip.indexOf(":") < 0).map((e) => e.ip);
  assert.deepEqual(Array.from(v4), ["104.16.1.9", "104.16.2.3"],
    "1.9 带 CTCC、2.3 多源交叉，各网段只留它们");
  assert.equal(one.kept, 4);
});

test("1.3.13 /24 精简：默认参数就是每段 2 个（不传参也能用）", () => {
  const r = D.pruneEntriesBySlash24(PRUNE_SAMPLE);
  assert.equal(r.per24, 2);
  assert.equal(r.kept, 6);
});

test("1.3.13 /24 精简：同分按首次出现顺序，结果稳定可复现", () => {
  const a = D.pruneEntriesBySlash24(PRUNE_SAMPLE, 2).entries.map((e) => e.ip);
  const b = D.pruneEntriesBySlash24(PRUNE_SAMPLE.slice(), 2).entries.map((e) => e.ip);
  assert.deepEqual(Array.from(a), Array.from(b));
});

test("1.3.13 /24 精简：接线——fetchQualityLive 入池前必调、并把精简前后数量写进日志", () => {
  const live = extractFunction(rendererScript, "fetchQualityLive");
  assert.ok(live.includes("pruneEntriesBySlash24(allEntries, prunePer24)"), "没接精简函数");
  assert.ok(live.includes("/24 网段精简 \"+pruned.before+\" → \"+pruned.kept"), "精简日志缺前后数量");
  assert.ok(live.includes("e.src=src.key"), "没给条目记来源键，多源交叉优先就永远命中不了");
  assert.ok(live.includes("prunePer24"), "精简开关没接到运行时变量");
});

test("1.3.13 /24 精简：网页版 v34 同口径（同一套函数与日志措辞）", () => {
  const live = extractFunction(webScript, "fetchQualityLive");
  assert.ok(live.includes("pruneEntriesBySlash24(allEntries, prunePer24)"));
  assert.ok(live.includes("/24 网段精简 \"+pruned.before+\" → \"+pruned.kept"));
  assert.equal(W.pruneEntriesBySlash24(PRUNE_SAMPLE, 2).kept, 6);
});

/* ================= ⑥ invalid 统计去噪 ================= */

test("1.3.13 invalid：速度 / 延迟 token、域名、更新标记、版本号都不再计无效", () => {
  const r = D.parsePoolText([
    "162.159.198.1:443#麒麟优选 | 12-05 23:10 | BestCF.pages.dev",
    "104.16.135.31:443#麒麟优选 | 电信 | 104.16.135.31 | 158.08ms | 1.69mb/s",
    "104.25.249.248:443#vvHan优选 | 移动 | 86.72ms/0.75MB/s | 104.25.249.248",
    "ipv6.list.updated.at#Upd20261205_13:32",
    "version 1.3.13 ready",
  ].join("\n"));
  assert.equal(r.entries.length, 3);
  assert.equal(r.invalid, 0, "这些是行内辅助 token，不是无效 IP");
  assert.equal(r.invalidV6, 0);
});

test("1.3.13 invalid：真无效 IP（4 组数字但越界 / CIDR 前缀不对）仍然计数", () => {
  const r = D.parsePoolText([
    "999.1.1.1",
    "104.16.9.300",
    "104.16.5.6",
  ].join("\n"));
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].ip, "104.16.5.6");
  assert.equal(r.invalid, 2, "越界的点分写法要算真无效");
});

test("1.3.13 invalid：写坏的 v6 仍单独记 invalidV6（不静默吞）", () => {
  const r = D.parsePoolText("2606:4700::/32\n[2606:4700::1\n104.16.5.6");
  assert.equal(r.entries.length, 1);
  assert.equal(r.invalidV6, 2);
});

/* ================= ⑦ 11 项新源的拉取分支 ================= */

function mockFetch(bodies) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    for (const key of Object.keys(bodies)) {
      if (url.includes(key)) {
        const b = bodies[key];
        if (b === null) return { ok: false, status: 404, text: async () => "" };
        return { ok: true, text: async () => b };
      }
    }
    return { ok: false, status: 404, text: async () => "" };
  };
  impl.calls = calls;
  return impl;
}

const LANCELOT_SAMPLE = "# 400 best cf ips scanned at 2026-12-05 21:37\n104.18.42.204:443#SG 🇸🇬\n104.18.36.197:443#SG 🇸🇬";
const LEILAO_SAMPLE = "162.159.160.235:443#联通\n162.159.160.235:443#移动\n162.159.128.34:443#联通\n[2606:4700:10::2]:443#电信";
const UOUIN_SAMPLE = "162.159.198.1:443#麒麟优选 | 12-05 23:10 | BestCF.pages.dev\n104.16.135.31:443#麒麟优选 | 电信 | 104.16.135.31 | 158.08ms | 1.69mb/s";
const VVHAN4_SAMPLE = "162.159.198.1:443#vvHan优选IPv4 | 12-06 00:00 | BestCF.pages.dev\n104.25.249.248:443#vvHan优选 | 移动 | 86.72ms/0.75MB/s | 104.25.249.248";
const VVHAN6_SAMPLE = "[2a06:98c1:3106:a7:7be0:7645:dc51:fbe0]:443#vvHan优选IPv6 | 57.48ms/0.41MB/s | 2a06:98c1:3106:a7:7be0:7645:dc51:fbe0";
const LZJ_SAMPLE = "45.202.254.4:2083#辣子鸡优选 | 12-06 00:33 | BestCF.pages.dev\n104.18.42.204:443#辣子鸡优选 | 美国 US | 104.18.42.204:443";
const YXW_HS = "104.16.26.121#US-SJC\n104.16.251.36#US-SJC";
const YXW_CFIP = "104.26.1.86#SEA\n104.20.22.98#SJC";
const IPDB_API = "172.66.41.191\n172.66.43.97";
const CMCC_API = "104.16.249.115#CMCC\n104.18.83.92#CMCC";
const CT_API = "162.159.152.205#CT\n162.159.153.194#CT";
const SPEED_API = "172.64.229.145#CF-36.15MB/s";

test("1.3.13 fetchQualitySource(lancelot)：注释行跳过，标签里的国旗不干扰地区识别", async () => {
  D.fetch = mockFetch({ "LancelotRar/best-cf-ips": LANCELOT_SAMPLE });
  const r = await D.fetchQualitySource("lancelot");
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].ip, "104.18.42.204");
  assert.equal(r.entries[0].port, 443);
  assert.equal(r.invalid, 0);
});

test("1.3.13 fetchQualitySource(leilaomi)：top200 + carrier 三列表，运营商标签与 v6 都进池", async () => {
  const calls = [];
  D.fetch = async (url) => {
    calls.push(url);
    if (url.includes("bestip.leilaomi.cc.cd/sub")) {
      if (url.includes("carrier=CT")) return { ok: true, text: async () => "104.16.122.134:443#电信" };
      if (url.includes("carrier=CU")) return { ok: true, text: async () => "104.16.111.29:443#联通" };
      if (url.includes("carrier=CM")) return { ok: true, text: async () => "104.18.145.250:443#移动" };
      return { ok: true, text: async () => LEILAO_SAMPLE };
    }
    return { ok: false, status: 404, text: async () => "" };
  };
  const r = await D.fetchQualitySource("leilaomi");
  assert.equal(calls.filter((u) => u.includes("bestip.leilaomi.cc.cd")).length, 4,
    "top200 一次 + CT/CU/CM 三次");
  assert.ok(calls.some((u) => u.includes("&carrier=CT")), "carrier 参数要拼在 ?top=200 后面");
  const by = Object.fromEntries(r.entries.map((e) => [e.ip, e]));
  assert.equal(by["162.159.160.235"].carrier, "CUCC", "同一 IP 多标签只留第一条");
  assert.equal(by["104.16.122.134"].carrier, "CTCC");
  assert.equal(by["104.18.145.250"].carrier, "CMCC");
  assert.ok(by["2606:4700:10::2"], "v6 标签行也进池");
});

test("1.3.13 fetchQualitySource(uouin / lzj)：只走 bestcf.pages.dev 镜像，速度 token 不计无效", async () => {
  D.fetch = mockFetch({ "bestcf.pages.dev/uouin": UOUIN_SAMPLE, "bestcf.pages.dev/lzj": LZJ_SAMPLE });
  const u = await D.fetchQualitySource("uouin");
  assert.equal(u.entries.length, 2);
  assert.equal(u.invalid, 0);
  const l = await D.fetchQualitySource("lzj");
  assert.equal(l.entries.length, 2);
  assert.equal(l.invalid, 0);
});

test("1.3.13 fetchQualitySource(vvhan)：v4 + v6 两个文件都拉，方括号 v6 正常进池", async () => {
  D.fetch = mockFetch({ "vvhan/ipv4.txt": VVHAN4_SAMPLE, "vvhan/ipv6.txt": VVHAN6_SAMPLE });
  const r = await D.fetchQualitySource("vvhan");
  const ips = r.entries.map((e) => e.ip);
  assert.ok(ips.includes("104.25.249.248"));
  assert.ok(ips.includes("2a06:98c1:3106:a7:7be0:7645:dc51:fbe0"));
  const v6 = r.entries.find((e) => e.ip.indexOf(":") >= 0);
  assert.equal(v6.port, 443);
});

test("1.3.13 fetchQualitySource(yuanxiawan)：两个文件都并上", async () => {
  D.fetch = mockFetch({ "high_score_ips.txt": YXW_HS, "cfip.txt": YXW_CFIP });
  const r = await D.fetchQualitySource("yuanxiawan");
  assert.equal(r.entries.length, 4);
});

test("1.3.13 fetchQualitySource(ipdbapi)：只用官方优选 API 的裸 IP 数据", async () => {
  D.fetch = mockFetch({ "ipdb.api.030101.xyz": IPDB_API });
  const r = await D.fetchQualitySource("ipdbapi");
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].ip, "172.66.41.191");
});

test("1.3.13 fetchQualitySource(cml090227)：三端点走 normalizeCf090227，#CT 被打成 CTCC，速度榜只留裸 IP", async () => {
  D.fetch = mockFetch({
    "addressesapi.090227.xyz/cmcc": CMCC_API,
    "addressesapi.090227.xyz/ct": CT_API,
    "addressesapi.090227.xyz/ip.164746.xyz": SPEED_API,
  });
  const r = await D.fetchQualitySource("cml090227");
  const by = Object.fromEntries(r.entries.map((e) => [e.ip, e]));
  assert.equal(by["104.16.249.115"].carrier, "CMCC");
  assert.equal(by["162.159.152.205"].carrier, "CTCC", "原始 #CT 必须归一化成 CTCC");
  assert.equal(by["172.64.229.145"].carrier, null, "ip.164746.xyz 是速度榜，不打分线标签");
  assert.equal(by["172.64.229.145"].region, null, "更不许把 #CF-36.15MB/s 当地区");
});

test("1.3.15 jonamev6 已整条移除：清单、分支、URL 常量都不再有它（网页版同口径）", async () => {
  for (const [name, R, script] of [["桌面", D, rendererScript], ["网页版", W, webScript]]) {
    assert.ok(!Array.from(R.QUALITY_SOURCES).map((s) => s.key).includes("jonamev6"), name + " 清单还有 jonamev6");
    await assert.rejects(() => R.fetchQualitySource("jonamev6"), /未知/, name + " 还有 jonamev6 分支");
    assert.ok(!script.includes("JONAME_V6_URL"), name + " 还留着 joname1 v6 地址常量");
    assert.ok(!script.includes("joname1/BestCFip/main/ipv6.txt"), name + " 还留着 joname1 v6 地址");
  }
});

test("1.3.13 fetchQualitySource(cleanip / cfhub / nirevil)：页面与 JSON 型源各走自己的解析器", async () => {
  D.fetch = mockFetch({
    "cleanip.io/cf-best-ip": CLEANIP_HTML,
    "cfhub.1molchuan.top": JSON.stringify(CFHUB_JSON),
    "NiREvil/vless": JSON.stringify(NIREVIL_JSON),
  });
  const c = await D.fetchQualitySource("cleanip");
  assert.equal(c.entries.length, 5);
  const f = await D.fetchQualitySource("cfhub");
  assert.equal(f.entries.length, 7);
  const n = await D.fetchQualitySource("nirevil");
  assert.equal(n.entries.length, 3);
});

test("1.3.13 fetchQualityFiles：单文件失败只记日志、其余照常；全失败才抛错", async () => {
  D.fetch = mockFetch({ "high_score_ips.txt": YXW_HS, "cfip.txt": null });
  const before = D.logs.length;
  const r = await D.fetchQualitySource("yuanxiawan");
  assert.equal(r.entries.length, 2);
  assert.ok(D.logs.slice(before).some((l) => l.msg.includes("yuanxiawan 拉取失败")), "失败要留日志");

  D.fetch = mockFetch({});
  await assert.rejects(() => D.fetchQualitySource("yuanxiawan"), /yuanxiawan 全部拉取失败/);
});

test("1.3.13 fetchQualityFiles：全部 200 但 0 条有效条目按失败抛错（与 yilovezy 的 P3 同口径）", async () => {
  D.fetch = mockFetch({ "high_score_ips.txt": "", "cfip.txt": "" });
  await assert.rejects(() => D.fetchQualitySource("yuanxiawan"), /yuanxiawan 有效条目为 0/);
});

test("1.3.13 未知源仍报错", async () => {
  await assert.rejects(() => D.fetchQualitySource("findping"), /未知的优质源/);
});

/* ================= ⑧ 接线与版本 ================= */

const EXPECTED_KEYS = ["dustinwin", "wetest", "cfyes", "vps789", "cf090227", "liaowan", "yilovezy",
  "lancelot", "leilaomi", "uouin", "vvhan", "lzj", "yuanxiawan", "ipdbapi", "cml090227",
  "cleanip", "cfhub", "nirevil"];

test("1.3.13 优质源列表：18 个源（1.3.15 起 joname1 v6 已移除），桌面与网页版同一份清单", () => {
  assert.deepEqual(Array.from(D.QUALITY_SOURCES).map((s) => s.key), EXPECTED_KEYS);
  assert.deepEqual(Array.from(W.QUALITY_SOURCES).map((s) => s.key), EXPECTED_KEYS);
});

test("1.3.13 源地址常量就是核验文档里的真地址（镜像只用 bestcf.pages.dev）", () => {
  assert.equal(D.LANCELOT_TOP400_URL,
    "https://raw.githubusercontent.com/LancelotRar/best-cf-ips/main/best-cf-ip-scanned-top400.txt");
  assert.equal(D.LEILAO_TOP_URL, "https://bestip.leilaomi.cc.cd/sub?top=200");
  assert.equal(D.BCF_MIRROR_URL, "https://bestcf.pages.dev");
  assert.equal(D.UOUIN_URL, "https://bestcf.pages.dev/uouin/all.txt");
  assert.equal(D.VVHAN_V4_URL, "https://bestcf.pages.dev/vvhan/ipv4.txt");
  assert.equal(D.VVHAN_V6_URL, "https://bestcf.pages.dev/vvhan/ipv6.txt");
  assert.equal(D.LZJ_URL, "https://bestcf.pages.dev/lzj/all.txt");
  assert.equal(D.IPDB_API_URL, "https://ipdb.api.030101.xyz/?type=bestcf&country=true");
  assert.equal(D.CML090227_BASE, "https://addressesapi.090227.xyz/");
  assert.equal(D.CLEANIP_PAGE_URL, "https://cleanip.io/cf-best-ip");
  assert.equal(D.CFHUB_API_URL, "https://cfhub.1molchuan.top/api/v1/pools");
  assert.equal(D.NIREVIL_V4_URL,
    "https://raw.githubusercontent.com/NiREvil/vless/refs/heads/main/sub/Cf-ipv4.json");
  /* 旧的 tools12345 镜像不许出现在任何新源里 */
  assert.ok(!rendererHtml.includes("bestcf.tools12345.com"));
});

test("1.3.13 「严禁接入」的源一处都不许出现：FindPing / NiREvil v6 / joname1 v4 / 8 个排除源", () => {
  /* 结论里点名的排除源一个都不许进优质库清单或新源地址（历史 COMMUNITY_SOURCES 里的
     老源另属 v31 之前的事，本版不动、这里也不去碰——下面断言只查优质库接线。
     注意：旧断言拿 "BestCFip/main/ipv4.txt" 查全脚本是空转——真实地址是
     ".../joname1/BestCFip/refs/heads/main/ipv4.txt"（多了 /refs/heads/），
     且 fetchQualitySource 里 URL 全走常量、QUALITY_SOURCES 里只有 key+label，
     字面 URL 断言本来就不会出现在接线里；真正有效的断言是 key 与 URL 常量。 */
  const keys = Array.from(D.QUALITY_SOURCES).map((s) => s.key);
  for (const bad of ["findping", "nirevil6", "jonamev4", "jonamev6", "svip", "handsomemjz", "loveztm",
    "kafemars", "v2too", "cmliu", "tiancheng"]) {
    assert.ok(!keys.includes(bad), "优质源清单不许有 " + bad);
  }
  const src = extractFunction(rendererScript, "fetchQualitySource");
  for (const badKey of ["jonamev4", "nirevil6", "findping"]) {
    assert.ok(!src.includes('"' + badKey + '"'), "fetchQualitySource 不许有 " + badKey + " 分支");
  }
  for (const badConst of ["JONAME_V4_URL", "NIREVIL_V6_URL"]) {
    assert.ok(!rendererScript.includes("var " + badConst), "桌面不许有 " + badConst);
    assert.ok(!webScript.includes("var " + badConst), "网页版不许有 " + badConst);
  }
  assert.ok(!rendererScript.includes("findping.com"), "FindPing 只当参考页，不许出现它的地址");
});

test("1.3.13 面板文案：实时源条数跟随清单（1.3.15 起 18 个）、ECH 1034 提示、辣子鸡 73.3%、CleanIP 跳全网、cfhub median 口径", () => {
  for (const s of ["另有 18 个实时源", "ECH 1034", "73.3%", "严格跳过「全网」", "median_ms"]) {
    assert.ok(rendererHtml.includes(s), "桌面面板缺：" + s);
  }
  assert.ok(rendererHtml.includes("X-Real-IP"));
  assert.ok(webHtml.includes("加上 18 个分运营商实时源"));
  assert.ok(webHtml.includes("ECH 1034"));
  /* 网页版的跨域说明必须写在卡片里，不能只在代码注释里 */
  assert.ok(webHtml.includes("网页版跨域"));
  assert.ok(webHtml.includes("公共中转"));
});

test("1.3.13 精简开关：面板有下拉、状态持久化（collectState / loadState 两处）", () => {
  assert.ok(rendererHtml.includes('id="prunePer24Sel"'), "面板缺精简下拉");
  assert.ok(rendererHtml.includes("每段 2 个（默认）"));
  assert.ok(rendererHtml.includes("关闭（全量入池）"));
  assert.ok(rendererScript.includes("prune24:prunePer24"), "collectState 没存精简档位");
  assert.ok(rendererScript.includes("prunePer24=d.prune24"), "loadState 没读回精简档位");
  assert.ok(webScript.includes("prune24:prunePer24"));
  assert.ok(webScript.includes("prunePer24=d.prune24"));
});

test("1.3.13 网页版跨域兜底：corsRelayUrl / webFetchChain 存在，且页面 / JSON 型源都走它", () => {
  for (const fn of ["corsRelayUrl", "webFetchChain"]) {
    assert.ok(webScript.includes("function " + fn), "网页版缺 " + fn);
  }
  const src = extractFunction(webScript, "fetchQualitySource");
  assert.ok(src.includes("webFetchChain(CLEANIP_PAGE_URL)"), "CleanIP 没走跨域兜底");
  assert.ok(src.includes("webFetchChain(CFHUB_API_URL)"), "cfhub 没走跨域兜底");
  assert.ok(src.includes("webFetchChain(IPDB_API_URL)"), "IPDB API 没走跨域兜底");
  assert.ok(src.includes("webFetchChain(CML090227_BASE"), "addressesapi 没走跨域兜底");
  assert.ok(src.includes("（网页版可能被跨域拦"), "失败文案要说明网页版跨域限制");
});

test("1.3.14 版本：桌面 1.3.16 / 网页版 v37 / 安卓 1.3.4（versionCode 8）", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.ok(rendererHtml.includes(VH.badge));
  assert.ok(fs.readFileSync(ROOT_HTML_PATH, "utf8").includes(VH.badge));
  assert.ok(webHtml.includes(VH.webTitle));
  assert.ok(webHtml.includes(VH.webBadgeSpan));
  const gradle = fs.readFileSync(ANDROID_GRADLE, "utf8");
  assert.match(gradle, new RegExp("versionCode " + VH.androidVersionCode));
  assert.ok(gradle.includes('versionName "' + VH.androidVersion + '"'));
  assert.equal(JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8")).version, VH.androidVersion);
  assert.ok(fs.readFileSync(README_PATH, "utf8").includes("v1.3.13"));
  assert.ok(fs.readFileSync(SYNC_PATH, "utf8").includes("桌面版 1.3.13"));
});

test("1.3.13 发版纪律：updates.json 不提前写未发版版本（只断言不变量）", () => {
  const up = JSON.parse(fs.readFileSync(UPDATES_PATH, "utf8"));
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  const apk = JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8"));
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  assert.ok(cmp(up.windows.version, pkg.version) <= 0, "windows 清单不能超前");
  assert.ok(cmp(up.android.version, apk.version) <= 0, "android 清单不能超前");
  assert.ok(up.windows.downloadUrl.endsWith("youxuan-desktop-" + up.windows.version + "-portable.exe"));
  assert.match(up.windows.sha256, /^[0-9a-f]{64}$/);
  assert.ok(fs.existsSync(UPDATES_PATH));
});

test("1.3.13 两份 index.html 逐字节一致；安卓 www 已按新徽标与新解析器同步", () => {
  assert.equal(fs.readFileSync(HTML_PATH, "utf8"), fs.readFileSync(ROOT_HTML_PATH, "utf8"));
  for (const p of [
    path.join(ROOT, "android-app", "www", "index.html"),
    path.join(ROOT, "android-app", "android", "app", "src", "main", "assets", "public", "index.html"),
  ]) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes(VH.badge), p + " 未同步新徽标");
    assert.ok(html.includes("function parseCleanIpHtml"), p + " 未同步 CleanIP 解析器");
    assert.ok(html.includes("function pruneEntriesBySlash24"), p + " 未同步 /24 精简");
    assert.ok(!html.includes('id="yxRouteBar"'), p + " 安卓副本不应带桌面专属路由面板");
  }
});

test("1.3.13 package.json 的 test 脚本已收录本文件", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  assert.ok(pkg.scripts.test.includes("test/v1313-sources-prune.test.js"), "test 脚本未补 v1313");
});

/* ================= ⑨ 实拉抽测（CI 默认跳过） ================= */

const LIVE = process.env.YX_LIVE === "1";
test("1.3.13 实拉抽测：新源上游格式没变（设 YX_LIVE=1 才跑）", { skip: !LIVE }, async () => {
  D.fetch = globalThis.fetch;
  const expect = { lancelot: 300, leilaomi: 100, uouin: 20, vvhan: 20, lzj: 20,
    yuanxiawan: 20, ipdbapi: 5, cml090227: 5, cleanip: 40, cfhub: 10, nirevil: 20 };
  for (const [key, min] of Object.entries(expect)) {
    const r = await D.fetchQualitySource(key);
    assert.ok(r.entries.length >= min, key + " 实拉条目过少：" + r.entries.length);
    assert.equal(r.invalid, 0, key + " 出现无效残段（上游格式可能变了）");
  }
});
