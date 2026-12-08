/**
 * test/v31-partner.test.js — 桌面版 1.3.5 / 网页版 v31：伙伴 v31 合并
 *
 * 覆盖 9 项合并 + 总览首屏精简（Lei 2026-12-04 补充）：
 *  1 三网筛选认来源分线（carrierTagOf / carrierMatchResult / 行内紫色标签 / 排名·导出·计数）
 *  2 一键三网分线直出（三栏面板；hero 入口与面板入口同一份 threeWayFetch）
 *  3 raw.githubusercontent.com 加 jsDelivr 镜像 fallback（单源 10s、整链 45s、重试 1 次）
 *  4 归属地结果按 IP 缓存 7 天（localStorage，上限 3000 条）
 *  5 候选池为空时点「开始优选」自动拉精选源再开测
 *  6 优选参数只留常用项（首屏只留每地区保留），其余进「高级参数」折叠
 *  7 反代 IP 页两个快捷筛选（仅看精品线路 / 亚太低延迟）
 *  8 FOFA 接入（7 条模板 + 网页查询 + API 查询并合并；Key 只存本机）
 *  9 网页版出口归属指示（降级模式：只看出口国家码，30 秒刷新）
 * 红线：三网追踪工具引用 0 处；N1–N9 不动（N2 文案、N5 源健康面板、N8 三按钮、N6 桌面 dlValueOf 兜底）。
 *
 * 被测函数从交付文件 renderer/index.html 里原样抽出（v135-n1-n9.test.js 的套路）。
 * 不断言网页版部署文件——本次只合代码不部署，部署由协调员之后做。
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

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const rootHtml = fs.readFileSync(ROOT_HTML_PATH, "utf8");

function extractFunction(src, name) {
  const re = new RegExp("function " + name + "\\s*\\(");
  const m = re.exec(src);
  assert.ok(m, "function " + name + " not found");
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
function extractBlockBefore(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, "block start not found: " + startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, "block end not found: " + endMarker);
  return src.slice(a, b); /* 不含 endMarker：结尾标记本身是下一个函数的签名 */
}
function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, "block start not found: " + startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, "block end not found: " + endMarker);
  return src.slice(a, b + endMarker.length);
}

/* ================= 1: 来源分线 ================= */

function loadCarrier() {
  const pieces = [
    extractVar(rendererScript, "PREMIUM_BY_ASN"),
    extractVar(rendererScript, "CARRIER_ASNS"),
    extractVar(rendererScript, "CARRIER_INFO"),
    extractVar(rendererScript, "CARRIER_TAG_INFO"),
    extractVar(rendererScript, "CARRIER_TAG_TO_FILTER"),
    extractFunction(rendererScript, "carrierInfoOf"),
    extractFunction(rendererScript, "premiumInfoOf"),
    extractFunction(rendererScript, "parseAsn"),
    extractFunction(rendererScript, "carrierMatch"),
    extractFunction(rendererScript, "carrierTagOf"),
    extractFunction(rendererScript, "carrierTagKey"),
    extractFunction(rendererScript, "carrierMatchResult"),
    extractFunction(rendererScript, "resultAsn"),
    extractFunction(rendererScript, "resultOrg"),
    extractFunction(rendererScript, "lineTagsHtml"),
    extractFunction(rendererScript, "esc"),
  ];
  const sandbox = {
    console,
    pxAsnOf: () => null,
    pxOrgOf: () => null,
  };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("1 carrierTagOf：#CTCC/#CUCC/#CMCC、中文名、线路号都认，认不出不猜", () => {
  const R = loadCarrier();
  assert.equal(R.carrierTagOf("#CTCC"), "CTCC");
  assert.equal(R.carrierTagOf("1.1.1.1#CUCC"), "CUCC");
  assert.equal(R.carrierTagOf("1.1.1.1#CMCC"), "CMCC");
  assert.equal(R.carrierTagOf("电信"), "CTCC");
  assert.equal(R.carrierTagOf("联通"), "CUCC");
  assert.equal(R.carrierTagOf("移动"), "CMCC");
  assert.equal(R.carrierTagOf("CN2"), "CTCC");
  assert.equal(R.carrierTagOf("CUII"), "CUCC");
  assert.equal(R.carrierTagOf("CMIN2"), "CMCC");
  assert.equal(R.carrierTagOf("AS9929"), "CUCC");
  assert.equal(R.carrierTagOf("AS58807"), "CMCC");
  assert.equal(R.carrierTagOf("#HK"), null);
  assert.equal(R.carrierTagOf(""), null);
  assert.equal(R.carrierTagOf(null), null);
});

test("1 carrierMatchResult：ASN 命中或来源分线命中任一即可；ALL 不过滤", () => {
  const R = loadCarrier();
  const asnOnly = { ip: "1.1.1.1", geo: { asn: "AS4809" } };
  const srcOnly = { ip: "2.2.2.2", carrier: "CUCC" };
  const neither = { ip: "3.3.3.3", carrier: null };
  assert.equal(R.carrierMatchResult(asnOnly, "AS4809"), true);
  assert.equal(R.carrierMatchResult(asnOnly, "AS9929"), false);
  assert.equal(R.carrierMatchResult(srcOnly, "AS9929"), true);
  assert.equal(R.carrierMatchResult(srcOnly, "AS4809"), false);
  assert.equal(R.carrierMatchResult(neither, "AS4809"), false);
  assert.equal(R.carrierMatchResult(neither, "ALL"), true);
  assert.equal(R.carrierMatchResult({ ip: "4.4.4.4", carrier: "CMCC" }, "AS58807"), true);
});

test("1 lineTagsHtml：来源分线标紫色标签；与 ASN 优质标签可同时出现；无分线不标", () => {
  const R = loadCarrier();
  const withSrc = R.lineTagsHtml({ ip: "1.1.1.1", carrier: "CTCC" });
  assert.ok(withSrc.includes("来源分线 · 电信"), "应有来源分线标签");
  assert.ok(withSrc.includes("srcline"), "应有 srcline 样式");
  assert.ok(withSrc.includes("来源方自己"), "应注明是来源方分组");
  const both = R.lineTagsHtml({ ip: "2.2.2.2", geo: { asn: "AS9929" }, carrier: "CUCC" });
  assert.ok(both.includes("优质线路"), "ASN 优质标签仍在");
  assert.ok(both.includes("来源分线 · 联通"), "来源分线标签同时在");
  const none = R.lineTagsHtml({ ip: "3.3.3.3" });
  assert.ok(!none.includes("来源分线"), "无分线不标");
});

function loadPool() {
  const pieces = [
    extractVar(rendererScript, "REGION_NAMES"),
    extractVar(rendererScript, "TAG2REGION"),
    extractBlockBefore(rendererScript, "/* 中文名 → 地区码", "function detectRegion(tag){"),
    extractFunction(rendererScript, "detectRegion"),
    extractFunction(rendererScript, "isIPv4"),
    extractFunction(rendererScript, "jsonPoolItems"),
    extractFunction(rendererScript, "lineRegionHint"),
    extractFunction(rendererScript, "carrierTagOf"),
    /* 1.3.11：parsePoolText 依赖块内的 normalizeIpV6 / parseHostPortToken / normalizeIpAny，
       所以从块首注释起取整段（含 helper），不再只取函数本体 */
    extractBlock(rendererScript, "/* 解析列表文本：纯 IP、IP:端口#地区、CIDR 段、中文名",
      "  return {entries:entries, cidrs:cidrs, invalid:invalid, invalidV6:invalidV6, netZero:netZero};\n}"),
    extractFunction(rendererScript, "expandCidr"),
    extractFunction(rendererScript, "expandCidrList"),
    extractFunction(rendererScript, "ipToInt"),
    extractFunction(rendererScript, "intToIp"),
    extractFunction(rendererScript, "addToPool"),
  ];
  const sandbox = { console, pool: new Map(), srcOfIp: new Map() };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("1 parsePoolText：#CTCC/#CUCC/#CMCC 进 carrier，地区解析不受影响", () => {
  const R = loadPool();
  const r = R.parsePoolText("1.1.1.1#CTCC\n2.2.2.2:443#CUCC\n3.3.3.3#CMCC\n4.4.4.4#HK\n5.5.5.5 电信\n6.6.6.6");
  assert.equal(r.entries.length, 6);
  assert.equal(r.entries[0].carrier, "CTCC");
  assert.equal(r.entries[1].carrier, "CUCC");
  assert.equal(r.entries[1].port, 443);
  assert.equal(r.entries[2].carrier, "CMCC");
  assert.equal(r.entries[3].carrier, null);
  assert.equal(r.entries[3].region, "HK");
  assert.equal(r.entries[4].carrier, "CTCC"); /* 行内中文运营商名也认 */
  assert.equal(r.entries[5].carrier, null);
});

test("1 parsePoolText：JSON / JSONL 的 carrier 字段进池；CIDR 带分线标签展开后保留", () => {
  const R = loadPool();
  const j = R.parsePoolText('{"ip":"1.1.1.1","country":"HK","carrier":"CTCC"}');
  assert.equal(j.entries[0].carrier, "CTCC");
  assert.equal(j.entries[0].region, "HK");
  const jl = R.parsePoolText('{"ip":"2.2.2.2","country":"JP","line":"CUCC"}\n3.3.3.3');
  assert.equal(jl.entries[0].carrier, "CUCC");
  const c = R.parsePoolText("10.0.0.0/30#CTCC");
  assert.equal(c.cidrs.length, 1);
  assert.equal(c.cidrs[0].carrier, "CTCC");
  const expanded = R.expandCidrList(c.cidrs, 2);
  assert.equal(expanded.length, 2);
  assert.ok(expanded.every((e) => e.carrier === "CTCC"));
});

test("1 addToPool：carrier 随 IP 进池；重复 IP 后补 carrier，不覆盖已有", () => {
  const R = loadPool();
  R.addToPool([{ ip: "1.1.1.1", region: null, port: null, carrier: "CTCC" }], "quality");
  assert.equal(R.pool.get("1.1.1.1").carrier, "CTCC");
  R.addToPool([{ ip: "1.1.1.1", region: "HK", port: 443, carrier: "CUCC" }], "quality");
  assert.equal(R.pool.get("1.1.1.1").carrier, "CTCC"); /* 已有不覆盖 */
  R.addToPool([{ ip: "2.2.2.2", region: null, port: null, carrier: null }], "quality");
  R.addToPool([{ ip: "2.2.2.2", region: null, port: null, carrier: "CMCC" }], "quality");
  assert.equal(R.pool.get("2.2.2.2").carrier, "CMCC"); /* 空的后补 */
});

test("1 接线：排名/导出/计数/持久化都用 carrierMatchResult，renderPoolText 写回 #分线", () => {
  assert.ok(rendererScript.includes("carrierMatchResult(r, carrierFilter)"), "排名筛选未接 carrierMatchResult");
  assert.ok(rendererScript.includes("carrierMatchResult(r, expCarrierFilter)"), "导出筛选未接 carrierMatchResult");
  assert.ok(rendererScript.includes("carrierMatchResult(r, filter)"), "计数未接 carrierMatchResult");
  assert.ok(rendererScript.includes("carrierSrcCountOf"), "计数缺来源分线单列");
  assert.ok(rendererScript.includes('+(v.carrier?("#"+v.carrier):"")'), "候选池文本未写回分线标签");
  assert.ok(rendererScript.includes("carrier:(e.carrier && CARRIER_TAG_INFO[e.carrier]? e.carrier : null), edgePromoted"),
    "边缘池持久化缺 carrier");
  assert.ok(rendererScript.includes("carrier:(x.carrier && CARRIER_TAG_INFO[x.carrier]? x.carrier : null), ok:!!x.ok"),
    "历史快照持久化缺 carrier");
  assert.ok(rendererScript.includes("来源分线"), "排名页缺来源分线说明");
});

/* ================= 2: 一键三网分线直出 ================= */

function loadTw() {
  const pieces = [
    extractArrayVar(rendererScript, "TW_NETS"),
    extractArrayVar(rendererScript, "TW_SOURCES"),
    extractFunction(rendererScript, "twGroupsFromEntries"),
    extractFunction(rendererScript, "threeWayText"),
  ];
  const sandbox = { console, twState: { groups: { CTCC: [], CUCC: [], CMCC: [] } } };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("2 twGroupsFromEntries：按 carrier 分三栏；同网去重；无分线/非法跳过；端口默认 443", () => {
  const R = loadTw();
  const g = R.twGroupsFromEntries([
    { ip: "1.1.1.1", port: 443, carrier: "CTCC" },
    { ip: "1.1.1.1", port: 443, carrier: "CTCC" },
    { ip: "2.2.2.2", port: 2053, carrier: "CUCC" },
    { ip: "3.3.3.3", carrier: "CMCC" },
    { ip: "4.4.4.4", carrier: null },
    { ip: "5.5.5.5", carrier: "XX" },
    { ip: "", carrier: "CTCC" },
  ]);
  assert.equal(g.groups.CTCC.length, 1);
  assert.equal(g.groups.CUCC.length, 1);
  assert.equal(g.groups.CUCC[0].port, 2053);
  assert.equal(g.groups.CMCC.length, 1);
  assert.equal(g.groups.CMCC[0].port, 443);
});

test("2 threeWayText：本网 IP:端口一行一个", () => {
  const R = loadTw();
  R.twState.groups.CTCC = [{ ip: "1.1.1.1", port: 443 }, { ip: "2.2.2.2", port: 2053 }];
  assert.equal(R.threeWayText("CTCC"), "1.1.1.1:443\n2.2.2.2:2053");
  assert.equal(R.threeWayText("CUCC"), "");
});

test("2 接线：hero 入口与面板入口调同一份 threeWayFetch，只有一份实现；面板注明来源分线非实测", () => {
  assert.equal((rendererScript.match(/function threeWayFetch\(\)/g) || []).length, 1, "threeWayFetch 应只有一份实现");
  assert.ok(rendererScript.includes('$("btnThreeWay").addEventListener("click", threeWayFetch);'), "hero 入口未接 threeWayFetch");
  assert.ok(rendererScript.includes('$("btnTwFetch").addEventListener("click", threeWayFetch);'), "面板入口未接 threeWayFetch");
  assert.ok(rendererScript.includes('$("btnTwRun").addEventListener("click", function(){ threeWayImport("ALL"); });'), "全部导入入口缺失");
  assert.ok(rendererHtml.includes('id="threeWayPanel"'), "缺三栏面板");
  assert.ok(rendererHtml.includes('id="twCols"'), "缺三栏容器");
  assert.ok(rendererHtml.includes('id="twStats"'), "缺分线状态行");
  assert.ok(rendererScript.includes("任一失败不影响其余两栏") || rendererHtml.includes("任一失败不影响其余两栏"),
    "缺单源失败不影响其余两栏的说明");
  assert.ok(rendererHtml.includes("不是你这条线路的本地实测"), "缺来源分线非本地实测的注明");
  assert.ok(rendererScript.includes("runScopeCarrier"), "缺只测本网的 runScopeCarrier");
  assert.ok(rendererScript.includes("threeWayImport"), "缺导入并复测");
});

/* ================= 3: jsDelivr 镜像 fallback ================= */

test("3 ghMirror：raw 链接换 jsDelivr；非 raw 返回 null；refs/heads 形态也换", () => {
  const fn = extractFunction(rendererScript, "ghMirror");
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(fn, sandbox);
  assert.equal(
    sandbox.ghMirror("https://raw.githubusercontent.com/ymyuuu/IPDB/main/bestcf.txt"),
    "https://cdn.jsdelivr.net/gh/ymyuuu/IPDB@main/bestcf.txt");
  assert.equal(
    sandbox.ghMirror("https://raw.githubusercontent.com/svip-s/cloudflare_ip/refs/heads/main/best_ips.txt"),
    "https://cdn.jsdelivr.net/gh/svip-s/cloudflare_ip@main/best_ips.txt");
  assert.equal(sandbox.ghMirror("https://example.com/a.txt"), null);
  assert.equal(sandbox.ghMirror(""), null);
});

test("3 fetchChain：jsDelivr 镜像排前面先试；单源 10s、重试 1 次、整链 45s", () => {
  const fn = extractFunction(rendererScript, "fetchChain");
  assert.ok(fn.includes("ghMirror(u)"), "fetchChain 未补 jsDelivr 镜像");
  assert.ok(fn.includes("if(mir) push(mir);"), "镜像未排在原地址前面");
  assert.ok(fn.includes("Math.min(ms||15000, 10000)"), "单源超时未封顶 10 秒");
  assert.ok(fn.includes("fetchWithRetry(u, hop, 1, 600)"), "重试次数/间隔不是 1 次 / 600ms");
  assert.ok(fn.includes("45000"), "整链上限不是 45 秒");
  assert.ok(fn.includes("整条链超过 45 秒"), "整链超时文案不对");
});

/* ================= 4: 归属地缓存 7 天 ================= */

function loadGeoStore() {
  const store = {};
  const sandbox = {
    console,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
    },
    log: () => {},
    geoCache: {},
    geoCacheAt: {},
    GEO_LS: "youxuan-geo-v1",
    GEO_TTL: 7 * 86400000,
    GEO_KEEP: 3000,
    REGION_NAMES: { HK: "香港", JP: "日本", SG: "新加坡", US: "美国", CN: "中国" },
    _store: store,
  };
  vm.createContext(sandbox);
  for (const n of ["parseAsn", "geoNormalize", "geoStoreLoad", "geoStoreSave"]) {
    vm.runInContext(extractFunction(rendererScript, n), sandbox);
  }
  return sandbox;
}

test("4 geoStore：7 天内读回，过期丢弃；保存裁剪到 3000 条（取最新）", () => {
  const R = loadGeoStore();
  const now = Date.now();
  R._store["youxuan-geo-v1"] = JSON.stringify({
    "1.1.1.1": { at: now - 6 * 86400000, geo: { cc: "HK", city: "Hong Kong", region: "", org: "Cloudflare", src: "ipwho.is", asn: "AS13335" } },
    "2.2.2.2": { at: now - 8 * 86400000, geo: { cc: "JP", city: "", region: "", org: "", src: "ipwho.is", asn: "" } },
    "3.3.3.3": { at: now, geo: null },
  });
  R.geoStoreLoad();
  assert.equal(R.geoCache["1.1.1.1"].cc, "HK");
  assert.equal(R.geoCache["2.2.2.2"], undefined, "过期 8 天应丢弃");
  assert.equal(R.geoCache["3.3.3.3"], null, "查过但无结果的 null 也应读回");
  assert.ok(R.geoCacheAt["1.1.1.1"] > 0);
  /* 裁剪：GEO_KEEP 改小后只留最新 2 条 */
  R.GEO_KEEP = 2;
  R.geoCacheAt["9.9.9.9"] = now;
  R.geoCache["9.9.9.9"] = { cc: "SG", city: "", region: "", org: "", src: "ipwho.is", asn: "" };
  R.geoStoreSave();
  const saved = JSON.parse(R._store["youxuan-geo-v1"]);
  assert.equal(Object.keys(saved).length, 2);
  assert.ok(saved["9.9.9.9"], "最新应保留");
  assert.ok(saved["3.3.3.3"], "次新应保留");
  assert.ok(!saved["1.1.1.1"], "最旧应被裁掉");
});

test("4 接线：geoStoreLoad 在初始化跑；识别命中缓存不再发请求；跑完保存", () => {
  assert.ok(rendererScript.includes("geoStoreLoad();"), "初始化未调 geoStoreLoad");
  assert.ok(rendererScript.includes("GEO_TTL = 7*86400000"), "缓存有效期不是 7 天");
  assert.ok(rendererScript.includes("GEO_KEEP = 3000"), "缓存上限不是 3000 条");
  assert.ok(rendererScript.includes("geoCacheAt[r.ip]=Date.now();"), "查到后未记时间戳");
  assert.ok(rendererScript.includes("geoStoreSave();"), "识别完未保存缓存");
});

/* ================= 5: 空池自动拉源 ================= */

test("5 接线：空池点开始优选自动拉精选源；三网实时源在先，社区 Top 源在后", () => {
  assert.ok(rendererScript.includes("function autoLoadDefaultSources()"), "缺 autoLoadDefaultSources");
  assert.ok(rendererScript.includes("function fetchDefaultCommunity()"), "缺 fetchDefaultCommunity");
  assert.ok(rendererScript.includes("if(!entries.length){ autoLoadDefaultSources(); return; }"), "空池未走自动拉源");
  assert.ok(rendererScript.includes('var picks=["lancelot","hubbylei","ipdb"];'), "社区 Top 源 picks 不对");
  assert.ok(rendererScript.includes("entries.slice(0, 500)"), "默认社区源未限 500 个");
  assert.ok(rendererScript.includes("fetchQualityLive().then(function(){"), "未先拉三网实时源");
  assert.ok(rendererHtml.includes("自动先拉一遍精选源"), "空池提示文案未更新");
});

/* ================= 6 + 补充：首屏精简（高级参数折叠） ================= */

test("6/补充 首屏：只留每地区保留在折叠外；其余 14 项进高级参数；N2/N5/N8 不动", () => {
  const overview = rendererHtml;
  const advStart = overview.indexOf('<details class="advbox" id="advParams">');
  assert.ok(advStart > 0, "缺高级参数折叠");
  const advEnd = overview.indexOf("</details>", advStart);
  assert.ok(advEnd > advStart, "高级参数折叠未闭合");
  const before = overview.slice(0, advStart);
  const inside = overview.slice(advStart, advEnd);
  assert.ok(before.includes('id="keepPer"'), "每地区保留应在折叠外");
  for (const id of ["portSel", "filterConc", "refineConc", "refineTop", "dlTestSel", "timeoutSel",
    "latCap", "lossCapSel", "minDlKeep", "portFilterSel", "wJit", "wLoss", "wDlCap", "rangeSpec"]) {
    assert.ok(inside.includes(`id="${id}"`), id + " 应在高级参数折叠内");
    assert.ok(!before.includes(`id="${id}"`), id + " 不应出现在折叠外");
  }
  /* N2：待测序号文案原样保留 */
  assert.ok(overview.includes("待测序号范围（如 1-50,60）"), "N2 待测序号 label 被改乱");
  assert.ok(overview.includes("空 = 全部；填 100 只测第 100 个"), "N2 待测序号 placeholder 被改乱");
  /* N5：源健康面板原样保留 */
  assert.ok(overview.includes('id="srcHealthList"'), "N5 源健康面板被吃掉");
  assert.ok(overview.includes("<h2>源健康</h2>"), "N5 源健康标题被吃掉");
  /* N8：三个恢复默认按钮原样保留 */
  assert.ok(overview.includes('id="btnResetSettings"'), "N8 恢复浏览器默认按钮缺失");
  assert.ok(overview.includes('id="btnResetDesktop"'), "N8 恢复桌面默认按钮缺失");
  assert.ok(overview.includes('id="btnResetAll"'), "N8 全部恢复默认按钮缺失");
  assert.ok(overview.includes("恢复浏览器默认"), "N8 恢复浏览器默认文案被改乱");
  /* 折叠内的输入仍能被同步逻辑读到（syncOverviewParams 不依赖可见性） */
  assert.ok(rendererScript.includes("function syncOverviewParams()"), "缺 syncOverviewParams");
});

/* ================= 7: 反代快捷筛选 ================= */

function loadPxFilter() {
  const pieces = [
    extractVar(rendererScript, "PREMIUM_BY_ASN"),
    extractVar(rendererScript, "CARRIER_ASNS"),
    extractVar(rendererScript, "CARRIER_INFO"),
    extractFunction(rendererScript, "carrierInfoOf"),
    extractFunction(rendererScript, "premiumInfoOf"),
    extractFunction(rendererScript, "parseAsn"),
    extractFunction(rendererScript, "carrierMatch"),
    extractFunction(rendererScript, "premiumOfPx"),
    extractFunction(rendererScript, "pxSortValue"),
    extractFunction(rendererScript, "pxFiltered"),
  ];
  const sandbox = {
    console,
    pxBoard: null, pxOnlyTls: false, pxCarrierFilter: "ALL",
    pxPremOnly: false, pxApacOnly: false,
    pxSort: "score", pxSortDir: "desc", pxLocal: {},
  };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("7 pxFiltered：仅看精品线路只留 AS4809/9929/58807；亚太只留 HK/JP/SG", () => {
  const R = loadPxFilter();
  R.pxBoard = { nodes: [
    { ip: "1.1.1.1", asn: "AS4809", cc: "HK", score: 90 },
    { ip: "2.2.2.2", asn: "AS13335", cc: "JP", score: 80 },
    { ip: "3.3.3.3", asn: "AS9929", cc: "US", score: 70 },
    { ip: "4.4.4.4", asn: "AS4134", cc: "SG", score: 60 },
    { ip: "5.5.5.5", asn: "AS58807", cc: "DE", score: 50 },
  ] };
  assert.equal(R.pxFiltered().length, 5);
  R.pxPremOnly = true;
  assert.deepEqual(R.pxFiltered().map((n) => n.ip), ["1.1.1.1", "3.3.3.3", "5.5.5.5"]);
  R.pxPremOnly = false; R.pxApacOnly = true;
  assert.deepEqual(R.pxFiltered().map((n) => n.ip), ["1.1.1.1", "2.2.2.2", "4.4.4.4"]);
  R.pxPremOnly = true;
  assert.deepEqual(R.pxFiltered().map((n) => n.ip), ["1.1.1.1"]);
});

test("7 接线：两个快捷按钮存在；亚太筛选打开时排序切来源 TCP 升序；状态持久化", () => {
  assert.ok(rendererHtml.includes('id="pxPremBtn"'), "缺仅看精品线路按钮");
  assert.ok(rendererHtml.includes('id="pxApacBtn"'), "缺亚太低延迟按钮");
  assert.ok(rendererHtml.includes("仅看精品线路 (CN2/9929/CMIN2)"), "精品按钮文案不对");
  assert.ok(rendererHtml.includes("亚太低延迟 (HK/JP/SG)"), "亚太按钮文案不对");
  assert.ok(rendererScript.includes('if(pxApacOnly && pxSort!=="tcp"){ pxSort="tcp"; pxSortDir="asc"; }'),
    "亚太筛选未切来源 TCP 升序");
  assert.ok(rendererScript.includes("prem:pxPremOnly, apac:pxApacOnly"), "快捷筛选状态未持久化");
  assert.ok(rendererScript.includes("pxPremOnly = px.prem===true; pxApacOnly = px.apac===true;"), "快捷筛选状态未读回");
});

/* ================= 8: FOFA 接入 ================= */

test("8 FOFA_TEMPLATES：7 条模板齐全，含 HK/JP/SG/美西/精品 ASN/非常规端口/宽口径", () => {
  const arr = extractArrayVar(rendererScript, "FOFA_TEMPLATES");
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(arr + "\nthis.T=FOFA_TEMPLATES;", sandbox);
  const t = sandbox.T;
  assert.equal(t.length, 7);
  assert.ok(t[0].q.includes('country=="HK"'), "模板 1 应是香港");
  assert.ok(t[1].q.includes('country=="JP"'), "模板 2 应是日本");
  assert.ok(t[2].q.includes('country=="SG"'), "模板 3 应是新加坡");
  assert.ok(t[3].q.includes("Los Angeles"), "模板 4 应是美西");
  assert.ok(t[4].q.includes('asn=="4809"'), "模板 5 应含精品 ASN");
  assert.ok(t[5].q.includes('port=="2053"'), "模板 6 应含非常规端口");
  assert.ok(t[6].q.includes('cert="cloudflare"'), "模板 7 应是宽口径证书");
  for (const x of t) {
    assert.ok(x.q.includes('asn!="13335"') || x.label.includes("宽口径") || x.label.includes("精品") || x.label.includes("非常规"),
      x.label + " 应排掉 CF 自己或注明口径");
  }
});

test("8 fofaMergeResults：行转 IP+地区；无效 IP 计入；空结果返回 false", () => {
  const pieces = [
    extractVar(rendererScript, "REGION_NAMES"),
    extractVar(rendererScript, "TAG2REGION"),
    extractBlockBefore(rendererScript, "/* 中文名 → 地区码", "function detectRegion(tag){"),
    extractFunction(rendererScript, "detectRegion"),
    extractFunction(rendererScript, "isIPv4"),
    extractFunction(rendererScript, "fofaMergeResults"),
  ];
  const merged = [];
  const sandbox = {
    console,
    mergeEntries: (key, label, entries, invalid) => { merged.push({ key, label, entries, invalid }); },
  };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  /* 1.3.11：fofaMergeResults 改调 normalizeIpAny（v4/v6 都收），本用例只喂 v4，桩等价 */
  sandbox.normalizeIpAny = (v) => (typeof v === "string" && (sandbox.isIPv4(v) || (/^[0-9a-f:]+$/i.test(v) && v.indexOf(":") >= 0)) ? v : null);
  const ok = sandbox.fofaMergeResults([
    ["1.1.1.1", "443", "host", "Hong Kong", "Hong Kong"],
    ["2.2.2.2", "8443", "host", "Japan", "Tokyo"],
    ["999.999.999.999", "443", "host", "Singapore", "Singapore"],
    ["not-an-ip", "443", "host", "", ""],
    ["2606:4700::1", "443", "host", "Hong Kong", "Hong Kong"], /* 1.3.11：FOFA 的 v6 行也收 */
  ]);
  assert.equal(ok, true);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].key, "fofa");
  assert.equal(merged[0].entries.length, 3);
  assert.equal(merged[0].entries[2].ip, "2606:4700::1");
  assert.equal(merged[0].entries[0].region, "HK");
  assert.equal(merged[0].entries[1].region, "JP");
  assert.equal(merged[0].entries[1].port, 8443);
  assert.equal(merged[0].invalid, 2);
  assert.equal(sandbox.fofaMergeResults([]), false);
  assert.equal(sandbox.fofaMergeResults([["999.1.1.1", "443"]]), false);
});

test("8 fofaWebOpen：qbase64 网页查询链接；API 直连失败提示走网页查询", () => {
  const pieces = [
    extractFunction(rendererScript, "b64EncodeUtf8"),
    extractFunction(rendererScript, "fofaWebOpen"),
  ];
  let opened = null;
  const sandbox = {
    console,
    TextEncoder,
    btoa,
    window: { open: (url) => { opened = url; } },
  };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  sandbox.fofaWebOpen('server=="cloudflare" && country=="HK"');
  assert.ok(opened.startsWith("https://fofa.info/result?qbase64="), "网页查询地址不对");
  const b64 = decodeURIComponent(opened.split("qbase64=")[1]);
  assert.equal(Buffer.from(b64, "base64").toString("utf8"), 'server=="cloudflare" && country=="HK"');
  assert.ok(rendererScript.includes("https://fofa.info/api/v1/search/all?email="), "缺 FOFA API 地址");
  assert.ok(rendererScript.includes("API 直连失败（多半是浏览器跨域限制）：改用「在 FOFA 网页打开查询」"),
    "跨域失败未提示走网页查询");
  assert.ok(rendererScript.includes('var FOFA_LS="youxuan-fofa-v1";'), "FOFA Key 存储键不对");
  assert.ok(rendererScript.includes("Key 只在你点「记住」后存在本机浏览器，不上传"), "缺 Key 只存本机说明");
});

/* ================= 9: 出口归属指示（降级模式） ================= */

function loadNet() {
  const pieces = [
    extractFunction(rendererScript, "parseTraceLoc"),
    extractFunction(rendererScript, "netLabelText"),
    extractFunction(rendererScript, "netTitleText"),
  ];
  const sandbox = { console, netOnline: true, netExit: { cc: null, src: null, at: null } };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("9 parseTraceLoc：trace 文本取 loc；大小写不敏感；无 loc 返回 null", () => {
  const R = loadNet();
  assert.equal(R.parseTraceLoc("ip=1.2.3.4\nloc=CN\ncolo=HKG"), "CN");
  assert.equal(R.parseTraceLoc("loc=us"), "US");
  assert.equal(R.parseTraceLoc("loc=HK\n"), "HK");
  assert.equal(R.parseTraceLoc("no loc here"), null);
  assert.equal(R.parseTraceLoc(""), null);
});

test("9 netLabelText/netTitleText：本地直连 / 代理网络 / 离线三态；标题写明降级模式", () => {
  const R = loadNet();
  R.netExit = { cc: "CN", src: "Cloudflare trace" };
  assert.equal(R.netLabelText(), "本地直连 (CN)");
  assert.ok(R.netTitleText().includes("降级指示"), "CN 标题未写明降级模式");
  assert.ok(R.netTitleText().includes("看不到系统代理开关"), "CN 标题未写清看不到代理开关");
  R.netExit = { cc: "US", src: "ipwho.is" };
  assert.equal(R.netLabelText(), "代理网络 (US)");
  assert.ok(R.netTitleText().includes("降级指示"), "代理标题未写明降级模式");
  R.netExit = { cc: null };
  assert.equal(R.netLabelText(), "网络检测中…");
  R.netOnline = false;
  assert.equal(R.netLabelText(), "网络离线 / 检测失败");
});

test("9 接线：探测链 trace→trace→ipwho.is，每跳 4 秒，30 秒刷新；离线不发请求", () => {
  assert.ok(rendererScript.includes('netProbeTrace("https://www.cloudflare.com/cdn-cgi/trace")'), "缺主 trace");
  assert.ok(rendererScript.includes('netProbeTrace("https://speed.cloudflare.com/cdn-cgi/trace")'), "缺备用 trace");
  assert.ok(rendererScript.includes('netFetchJson("https://ipwho.is/", 4000)'), "缺 ipwho.is 回退");
  assert.ok(rendererScript.includes("setInterval(probeOnline, 30000)"), "未 30 秒刷新");
  assert.ok(rendererScript.includes("navigator.onLine===false"), "离线未短路");
  assert.ok(rendererHtml.includes(".onlinebadge.proxy"), "缺代理态样式");
  assert.ok(rendererHtml.includes("出口归属是降级指示"), "界面未写明降级模式");
  assert.ok(rendererHtml.includes("完整判定见下方代理识别"), "未注明完整判定在 1.3.4 代理识别");
  assert.ok(rendererScript.includes("proxycheck") || rendererScript.includes("代理识别"),
    "未提及 1.3.4 代理识别才是完整判定");
});

/* ================= 红线与版本 ================= */

test("红线：三网追踪工具引用在桌面代码里 0 处残留（不区分大小写）", () => {
  for (const [name, text] of [["渲染器", rendererHtml], ["根目录", rootHtml]]) {
    assert.ok(!new RegExp("ip-" + "batch" + "-" + "track", "i").test(text), name + " 仍有三网追踪工具引用");
    assert.ok(!new RegExp("ip" + "batchtrack", "i").test(text), name + " 仍有三网追踪工具引用");
    assert.ok(!new RegExp("batch-" + "track", "i").test(text), name + " 仍有三网追踪工具引用");
  }
});

test("红线：版本号跟随 package.json（当前 1.3.13）、网页 v34；N6 桌面 dlValueOf 保留线路兜底", () => {
  assert.equal(JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version, VH.pkgVersion);
  assert.ok(rendererHtml.includes(VH.badge), "徽标版本不对");
  const deskFn = extractFunction(rendererScript, "dlValueOf");
  assert.ok(deskFn.includes("lineInfo.down"), "N6：桌面版 dlValueOf 应保留线路兜底（伙伴的去兜底只改网页版，不合进来）");
});

test("红线：两份副本一致；proxycheck.js / updater.js 未动（与合并无关的文件保持原样）", () => {
  assert.equal(rendererHtml, rootHtml, "index.html 与 renderer/index.html 不一致");
  const a = fs.readFileSync(path.join(ROOT, "desktop.js"), "utf8");
  const b = fs.readFileSync(path.join(ROOT, "renderer", "desktop.js"), "utf8");
  assert.equal(a, b, "desktop.js 与 renderer/desktop.js 不一致");
  assert.ok(!fs.readFileSync(path.join(ROOT, "proxycheck.js"), "utf8").includes("threeWay"),
    "proxycheck.js 不应被本次合并改动");
  assert.ok(!fs.readFileSync(path.join(ROOT, "updater.js"), "utf8").includes("threeWay"),
    "updater.js 不应被本次合并改动");
});
