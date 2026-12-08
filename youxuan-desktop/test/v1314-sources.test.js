/**
 * test/v1314-sources.test.js — 桌面版 1.3.14 / 网页版 v35 / 安卓 1.3.2
 * 「清理 COMMUNITY_SOURCES 与双端对齐核实」
 *
 * 覆盖（对应交付 brief 的 A/B/C 三节）：
 *  A1  COMMUNITY_SOURCES 移除 svip-s 与 joname1 v4：桌面两份 index.html、网页版、安卓 www 五份文件同口径，
 *      且这两个地址与源键在全仓生产代码里不再出现；
 *  A2  8.6.112.47 不放宽、不加白名单：isTrueCfIp 维持段过滤拦截，代码注释写明 AS13335 但不在已发布 ips-v4；
 *  B3  网页版 cfyes / vps789 在 0 条时不再抛错、wetest 的 0 行报错文案两侧统一；
 *  B4  网页版 isTrueCfIp 接受 {cidr} 对象（与桌面同口径）；
 *  B5  两侧日志前缀 / 级别 / 段过滤数字口径一致；
 *  B6  v1312 评审里过期的「当前 1.3.12 口径」测试标题已改；
 *  C7  上游归组（1.3.15 起）：leilaomi 与 cml090227 同一组、lzj 单独一组 → /24 交叉不重复记分；
 *       joname1 v6 已整条移除（19 → 18），它的旧过渡键 shared-v6-set 一并作废；
 *  C8  CleanIP「全网」不是四列并集（实测口径写进注释）；
 *  C9  辣子鸡 73.3%（33/45）出处写在文档与面板上；
 *  版本与发版纪律：桌面 1.3.16 / 网页 v37 / 安卓 1.3.4，updates.json 不动、不打标签。
 *
 * 渲染器函数从交付文件原样抽出（与 v1311 / v1312 / v1313 同一套路）。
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
const V1312_TEST = path.join(ROOT, "test", "v1312-review.test.js");
const WEB_PATH = require("../config").paths.webHtml;
const ANDROID_WWW = path.join(ROOT, "android-app", "www", "index.html");
const ANDROID_ASSETS = path.join(ROOT, "android-app", "android", "app", "src", "main", "assets", "public", "index.html");
const ANDROID_GRADLE = path.join(ROOT, "android-app", "android", "app", "build.gradle");
const ANDROID_PKG = path.join(ROOT, "android-app", "package.json");

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rootHtml = fs.readFileSync(ROOT_HTML_PATH, "utf8");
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
    extractLine(src, /var PRUNE_PER24_DEFAULT = \d+;/, "PRUNE_PER24_DEFAULT"),
    extractLine(src, /var prunePer24 = PRUNE_PER24_DEFAULT;/, "prunePer24"),
    extractFunction(src, "slash24Of"),
    extractFunction(src, "pruneEntriesBySlash24"),
    extractFunction(src, "normalizeCf090227"),
    extractFunction(src, "parseWettestHtml"),
    extractFunction(src, "cfyesEntries"),
    extractFunction(src, "vps789Entries"),
    extractFunction(src, "addToPool"),
    extractFunction(src, "mergeEntries"),
    extractFunction(src, "sleep"),
    extractFunction(src, "outboundUrlError"),
    extractFunction(src, "fetchWithTimeout"),
    extractFunction(src, "fetchWithRetry"),
    extractFunction(src, "fetchChain"),
    extractFunction(src, "ghMirror"),
    extractFunction(src, "fetchPostText"),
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

/* ================= A1：COMMUNITY_SOURCES 移除 svip-s / joname1 v4 ================= */

test("1.3.14 A1：社区聚合只剩 5 个源，svip / joname 两个键与地址都没了", () => {
  const comm = extractBlock(rendererScript, "var COMMUNITY_SOURCES = [", "];");
  // 源键：只留 lancelot / ipdb / hubbylei / freenodes / xiu2
  const keys = Array.from(comm.matchAll(/\{key:"([a-z0-9]+)"/g)).map((m) => m[1]);
  assert.deepEqual(keys, ["lancelot", "ipdb", "hubbylei", "freenodes", "xiu2"], "桌面社区源清单不对：" + keys.join(","));
  assert.ok(!comm.includes("svip-s/cloudflare_ip"), "svip-s 地址还在");
  assert.ok(!comm.includes("joname1/BestCFip"), "joname1 地址还在");
  const webComm = extractBlock(webScript, "var COMMUNITY_SOURCES = [", "];");
  const webKeys = Array.from(webComm.matchAll(/\{key:"([a-z0-9]+)"/g)).map((m) => m[1]);
  assert.deepEqual(webKeys, keys, "网页版社区源清单与桌面不一致");
});

test("1.3.15 A1：五份生产文件都没有 svip-s / joname1 v4 / joname1 v6 的地址（含安卓 www 与 assets）", () => {
  const files = [HTML_PATH, ROOT_HTML_PATH, WEB_PATH, ANDROID_WWW, ANDROID_ASSETS];
  for (const p of files) {
    const s = fs.readFileSync(p, "utf8");
    assert.ok(!/raw\.githubusercontent\.com\/svip-s\//.test(s), p + " 仍有 svip-s 地址");
    assert.ok(!/joname1\/BestCFip\/(refs\/heads\/)?main\/ipv4\.txt/.test(s), p + " 仍有 joname1 v4 地址");
    /* 1.3.15：joname1 v6 与 LeilaoMi v6 完全重叠，整条移除（不再当冗余源留着） */
    assert.ok(!s.includes("joname1/BestCFip/main/ipv6.txt"), p + " joname1 v6 地址应已移除");
    assert.ok(!s.includes('{key:"jonamev6"'), p + " 还留着 jonamev6 源键");
  }
});

test("1.3.14 A1：社区聚合卡片副标题改成五个源（两侧一致）", () => {
  for (const s of [rendererHtml, webHtml]) {
    assert.ok(s.includes("五个社区公开源聚合"), "卡片副标题没改");
    assert.ok(!s.includes("七个社区公开源聚合"), "旧的「七个」还在");
  }
});

/* ================= A2：8.6.112.47 维持段过滤拦截 ================= */

test("1.3.14 A2：8.6.112.47 不在已发布 ips-v4 里 → isTrueCfIp 两侧都拦（不加白名单）", () => {
  const official = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
    "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
    "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
    "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
  for (const R of [D, W]) {
    R.cfState.cidrs = official.slice();
    assert.equal(R.isTrueCfIp("8.6.112.47"), false, "AS13335 但段外，必须拦");
    assert.equal(R.isTrueCfIp("8.6.112.77"), false);
    assert.equal(R.isTrueCfIp("104.16.0.14"), true, "官方段内照常放行");
    R.cfState.cidrs = null;
  }
});

test("1.3.14 A2：这条决定与理由写在两侧代码注释与 SYNC-RULES 里", () => {
  for (const s of [rendererScript, webScript]) {
    assert.ok(s.includes("8.6.112.47"), "注释没提这个地址");
    assert.ok(s.includes("AS13335"), "注释没写 AS13335");
    assert.ok(/不放宽|不加白名单/.test(s), "注释没写「不放宽、不加白名单」");
  }
  const sync = fs.readFileSync(SYNC_PATH, "utf8");
  assert.ok(sync.includes("8.6.112.47") && sync.includes("AS13335"), "SYNC-RULES 没记这条");
});

/* ================= B3：0 条时两侧语义一致 ================= */

test("1.3.14 B3：cfyes 返回 0 条时两侧都不抛错（返回空 entries，记「获得 0 个」）", async () => {
  const impl = mockFetch({ "api.hostmonit.com": JSON.stringify({ info: [] }) });
  for (const R of [D, W]) {
    R.fetch = impl;
    const r = await R.fetchQualitySource("cfyes");
    assert.equal(r.entries.length, 0);
  }
});

test("1.3.14 B3：vps789 返回 0 条时两侧都不抛错", async () => {
  const impl = mockFetch({ "vps789.com": JSON.stringify({ data: {} }) });
  for (const R of [D, W]) {
    R.fetch = impl;
    const r = await R.fetchQualitySource("vps789");
    assert.equal(r.entries.length, 0);
  }
});

test("1.3.14 B3：wetest 表格 0 行两侧都抛错，且文案统一", async () => {
  const impl = mockFetch({ "wetest.vip": "<html><table><tr><td>移动</td><td>no ip</td></tr></table></html>" });
  for (const R of [D, W]) {
    R.fetch = impl;
    await assert.rejects(() => R.fetchQualitySource("wetest"), /微测网：未解析到任何优选地址/);
  }
});

/* ================= B4：网页版 isTrueCfIp 接受 {cidr} 对象 ================= */

test("1.3.14 B4：网页版 isTrueCfIp 接 {cidr} 对象（以前只接字符串，传对象会静默全 false）", () => {
  W.cfState.cidrs = [{ cidr: "104.16.0.0/13" }, { cidr: "162.158.0.0/15" }];
  assert.equal(W.isTrueCfIp("104.16.0.14"), true);
  assert.equal(W.isTrueCfIp("162.159.1.1"), true);
  assert.equal(W.isTrueCfIp("8.8.8.8"), false);
  // 字符串与对象混着也认
  W.cfState.cidrs = ["172.64.0.0/13", { cidr: "104.16.0.0/13" }];
  assert.equal(W.isTrueCfIp("172.64.1.1"), true);
  assert.equal(W.isTrueCfIp("104.16.0.14"), true);
  W.cfState.cidrs = null;
});

/* ================= B5：日志前缀 / 级别 / 数字口径对齐 ================= */

test("1.3.14 B5：两侧日志统一「优质 IP 库 <源名>」前缀与「段过滤掉」措辞", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(src.includes('"优质 IP 库 "+src.label+"：获得 "'), name + " 逐源日志前缀不对");
    assert.ok(src.includes('"优质 IP 库 "+src.label+" 拉取失败：'), name + " 失败日志前缀不对");
    assert.ok(src.includes("段过滤掉 "), name + " 缺「段过滤掉」措辞");
    assert.ok(!src.includes("过滤非 CF 段"), name + " 还留着旧措辞「过滤非 CF 段」");
    assert.ok(!/"优质 "\+src\.label/.test(src), name + " 还有旧的「优质 <源名>」短前缀");
    assert.ok(!/log\("优质 "\+/.test(src), name + " 还有不带「IP 库」的优质 <源名> 前缀");
  }
  assert.ok(webScript.includes('var entries=parsed.entries, filtered=0, got=entries.length;'),
    "网页版「获得 N 个」的 N 应该是段过滤前的条数（与桌面同口径）");
});

test("1.3.14 B5：单源拉取失败统一 warn，整批失败才 err", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(src.includes('" 拉取失败："+(e && e.message? e.message : e), "warn");'), name + " 单源失败不是 warn");
    /* 逐源 / 逐文件 / 逐端点的失败都走 warn：优质库这一段里记 err 的只允许「整批失败」那一行 */
    const errLines = (src.match(/log\("优质 IP 库[^\n]*"err"\)/g) || [])
      .filter((l) => l.includes("拉取失败"));
    assert.deepEqual(errLines, ['log("优质 IP 库实时源拉取失败", "err")'],
      name + " 优质库里有单源失败记 err：" + errLines.join(" | "));
  }
  for (const src of [rendererScript, webScript]) {
    assert.ok(src.includes('log("优质 IP 库实时源拉取失败", "err")'), "整批失败应为 err");
  }
});

/* ================= B6：过期测试标题已改 ================= */

test("1.3.14 B6：v1312 评审里「当前 1.3.12 口径」的过期标题已改掉，断言仍是当前口径", () => {
  const s = fs.readFileSync(V1312_TEST, "utf8");
  assert.ok(!s.includes("当前 1.3.12 口径"), "过期标题还在");
  assert.ok(s.includes("工作流正本头部：通用 + 当前口径写明"), "标题没改成不带版本号的写法");
});

/* ================= C7：joname1 v6 与 LeilaoMi v6 重叠 → 不重复记分 ================= */

test("1.3.15 C7：上游归组只有两组——leilaomi 与 cml090227 同组、lzj 单独一组，源总数 18", () => {
  for (const [name, R] of [["桌面", D], ["网页版", W]]) {
    const keys = Array.from(R.QUALITY_SOURCES).map((x) => x.key);
    assert.equal(keys.length, 18, name + " 源数量不是 18");
    assert.ok(!keys.includes("jonamev6"), name + " 清单里还有 jonamev6");
    assert.equal(R.qualityUpstreamOf("leilaomi"), "leilaomi-cml", name + " leilaomi 上游组不对");
    assert.equal(R.qualityUpstreamOf("cml090227"), "leilaomi-cml", name + " cml090227 应与 leilaomi 同组");
    assert.equal(R.qualityUpstreamOf("lzj"), "lzj", name + " lzj 应单独一组");
    /* 其余源不参与归组：各算各的 */
    for (const k of ["dustinwin", "wetest", "cfyes", "vps789", "cf090227", "liaowan", "yilovezy",
      "lancelot", "uouin", "vvhan", "yuanxiawan", "ipdbapi", "cleanip", "cfhub", "nirevil"]) {
      assert.equal(R.qualityUpstreamOf(k), null, name + " " + k + " 不该有上游组");
    }
    /* 旧的过渡键不许再出现在代码里（历史注释可以写它为什么作废） */
    assert.ok(!rendererScript.includes('upstream:"shared-v6-set"'), "桌面还留着 shared-v6-set 绑定");
    assert.ok(!webScript.includes('upstream:"shared-v6-set"'), "网页版还留着 shared-v6-set 绑定");

  }
});

test("1.3.15 C7：/24 交叉打分按上游去重——同组两个源合起来只算一个上游", () => {
  const per24 = 1;
  const entries = [
    /* x 同时出现在 LeilaoMi 与 CMLiussss addressesapi：1.3.15 起算同一个上游，只该算 1 分 */
    { ip: "104.18.7.10", src: "leilaomi", srcUpstream: "leilaomi-cml" },
    { ip: "104.18.7.10", src: "cml090227", srcUpstream: "leilaomi-cml" },
    /* z 是真正两个不同上游：LeilaoMi + 辣子鸡 lzj（lzj 单独一组） */
    { ip: "104.18.7.20", src: "leilaomi", srcUpstream: "leilaomi-cml" },
    { ip: "104.18.7.20", src: "lzj", srcUpstream: "lzj" },
  ];
  for (const R of [D, W]) {
    const out = R.pruneEntriesBySlash24(entries, per24);
    assert.equal(out.kept, 1);
    assert.equal(out.entries[0].ip, "104.18.7.20", "同上游被拆成两分，把真正的多源 IP 挤掉了");
  }
  /* 对照：如果按源键算（旧口径），x 也是两分，先出现的 x 会赢——说明这条断言真的在验上游去重 */
  const naive = [
    { ip: "104.18.8.10", src: "leilaomi" },
    { ip: "104.18.8.10", src: "cml090227" },
    { ip: "104.18.8.20", src: "leilaomi" },
    { ip: "104.18.8.20", src: "lzj" },
  ];
  const outNaive = D.pruneEntriesBySlash24(naive, 1);
  assert.equal(outNaive.entries[0].ip, "104.18.8.10", "旧口径下同分先到先得（对照组）");
});

/* ================= C8 / C9：实拉核实结论写进注释与面板 ================= */

test("1.3.14 C8：CleanIP「全网不是四列并集」的实测口径写进两侧注释", () => {
  for (const [name, s] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(s.includes("不是四列并集"), name + " 注释没写核实结论");
    assert.ok(s.includes("交集为 0"), name + " 注释没写交集为 0");
    assert.ok(!s.includes("混着 29 条云厂商非 CF IP"), name + " 还留着旧的 29 条口径");
  }
});

test("1.3.14 C9：辣子鸡 73.3% 的面板措辞保留，SYNC-RULES 记明出处（33/45）", () => {
  assert.ok(rendererHtml.includes("73.3%"), "面板丢了验证标签");
  const sync = fs.readFileSync(SYNC_PATH, "utf8");
  assert.ok(sync.includes("33/45"), "SYNC-RULES 没记 33/45 出处");
  assert.ok(sync.includes("v6 池核验（第 1、2 份）"), "SYNC-RULES 没记核验文档出处");
});

/* ================= 版本与发版纪律 ================= */

test("1.3.14 版本：桌面 1.3.16 / 网页版 v37 / 安卓 1.3.4（versionCode 8）", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.equal(rootHtml, rendererHtml, "两份 index.html 必须逐字节一致");
  for (const p of [HTML_PATH, ROOT_HTML_PATH]) {
    assert.ok(fs.readFileSync(p, "utf8").includes(VH.badge), p + " 徽标未升");
  }
  assert.ok(webHtml.includes(VH.webTitle));
  assert.ok(webHtml.includes(VH.webBadgeSpan));
  const gradle = fs.readFileSync(ANDROID_GRADLE, "utf8");
  assert.match(gradle, new RegExp("versionCode " + VH.androidVersionCode));
  assert.ok(gradle.includes('versionName "' + VH.androidVersion + '"'));
  assert.equal(JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8")).version, VH.androidVersion);
  assert.ok(fs.readFileSync(README_PATH, "utf8").includes("v1.3.14"));
  assert.ok(fs.readFileSync(SYNC_PATH, "utf8").includes("桌面版 1.3.14"));
});

test("1.3.14 安卓 www 与 assets 同步了新徽标与本次改动", () => {
  for (const p of [ANDROID_WWW, ANDROID_ASSETS]) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes(VH.badge), p + " 未同步新徽标");
    assert.ok(html.includes("五个社区公开源聚合"), p + " 未同步社区源清理");
    assert.ok(!/raw\.githubusercontent\.com\/svip-s\//.test(html), p + " 仍有 svip-s");
    assert.ok(!html.includes('id="yxRouteBar"'), p + " 安卓副本不应带桌面专属路由面板");
  }
});

/* 1.3.15 评审修复（F1）：上面这处原来写死 "1.3.14" / "1.3.2"，推 v1.3.15 标签、清单回写后会在
   main 上变红——1.3.9 评审修过同款写死 "1.3.8" 的断言（D1，b9055766），1.3.11 评审又修过
   写死 "1.3.9" 的（v1311-sources.test.js），本轮是第三次。改成不变量：清单版本只许是已发版
   版本（不超前于开发中版本）+ 下载地址与清单版本自洽 + sha256 格式；发版回写后本用例保持绿。 */
test("1.3.15 发版纪律：updates.json 的版本不超前于开发版本（只断言不变量，不锁死已发版版本）", () => {
  const up = JSON.parse(fs.readFileSync(UPDATES_PATH, "utf8"));
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  assert.match(up.windows.version, /^\d+\.\d+\.\d+$/, "清单版本应为合法 semver");
  assert.ok(cmp(up.windows.version, pkg.version) <= 0, "清单 windows 不能超前于桌面版 package.json，否则就是提前写了未发版的版本");
  assert.ok(up.windows.downloadUrl.endsWith("youxuan-desktop-" + up.windows.version + "-portable.exe"), "下载地址必须与清单版本一致");
  assert.match(up.windows.sha256, /^[0-9a-f]{64}$/);
  const apkg = JSON.parse(fs.readFileSync(path.join(ROOT, "android-app", "package.json"), "utf8")).version;
  assert.match(up.android.version, /^\d+\.\d+\.\d+$/, "android 清单版本应为合法 semver");
  assert.ok(up.android.downloadUrl.match(new RegExp("youxuan-android-" + up.android.version.replace(/\./g,"\\.") + "-(?:release|debug)\\.apk$")), "android 下载地址必须与清单版本一致");
  assert.ok(cmp(up.android.version, apkg) <= 0, "android 清单版本不能超前于 android-app/package.json");
});

test("1.3.14 package.json 的 test 脚本已收录 v1314 文件", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  assert.ok(pkg.scripts.test.includes("test/v1314-sources.test.js"), "test 脚本未补 v1314");
});

/* ================= 实拉抽测（CI 默认跳过） ================= */

const LIVE = process.env.YX_LIVE === "1";
test("1.3.14 实拉抽测：cfyes / vps789 / wetest 三个对齐过的分支仍能解析真数据", { skip: !LIVE }, async () => {
  for (const [name, R] of [["桌面", D], ["网页版", W]]) {
    R.fetch = globalThis.fetch;
    const cf = await R.fetchQualitySource("cfyes");
    assert.ok(cf.entries.length > 0, name + " cfyes 实拉 0 条");
    const vp = await R.fetchQualitySource("vps789");
    assert.ok(vp.entries.length > 0, name + " vps789 实拉 0 条");
    const wt = await R.fetchQualitySource("wetest");
    assert.ok(wt.entries.length > 0, name + " wetest 实拉 0 条");
  }
});
