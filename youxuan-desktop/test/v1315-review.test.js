/**
 * test/v1315-review.test.js — 1.3.15 起的评审收尾用例（版本断言跟当前版本走）
 * 「删 joname1 v6、上游归组、稳定性复测、提前终止保留结果与复制带端口」
 *
 * 覆盖（对应交付 brief 的一～四节）：
 *  ① 源清理：joname1 v6 从 QUALITY_SOURCES 整条移除（19 → 18），分支 / URL 常量 / 面板文案五份文件同口径；
 *  ② 上游归组：QUALITY_UPSTREAM_GROUPS 只有 leilaomi-cml（leilaomi + cml090227）与 lzj 两组，
 *     /24 交叉打分按上游去重，旧过渡键 shared-v6-set 不再参与；
 *  ③ wetest 解析严格度两侧统一为 ip && op；cfyes 两侧都有防御性 toUpperCase；
 *     cfhub 的 published / national v4 硬跳过保留不删；
 *  ④ 稳定性复测（借鉴 MIKASA v1.1.1 想法、代码原创）：纯函数口径、只展示不改判定、0–5 轮、桌面接线；
 *  ⑤ 手动停止保留结果：finishStoppedRun 在四处停止分支接管、结果可看可导、仍不写历史/不发通知；
 *  ⑥ 结果复制默认带端口（含 IPv6 方括号）；⑦ 版本与发版纪律（updates.json 不超前、.github 副本口径合法）。
 *
 * 全部离线：渲染器与网页版函数从交付文件原样抽出，桌面阶段函数用桩探测跑行为。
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
const DESKTOP_JS = path.join(ROOT, "desktop.js");
const V1312_TEST = path.join(ROOT, "test", "v1312-review.test.js");
const WEB_PATH = require("../config").paths.webHtml;
const ANDROID_WWW = path.join(ROOT, "android-app", "www", "index.html");
const ANDROID_ASSETS = path.join(ROOT, "android-app", "android", "app", "src", "main", "assets", "public", "index.html");
const ANDROID_GRADLE = path.join(ROOT, "android-app", "android", "app", "build.gradle");
const ANDROID_PKG = path.join(ROOT, "android-app", "package.json");
const WORKFLOW = path.join(ROOT, "..", "ci", "workflow-ci-and-build.yml");

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rootHtml = fs.readFileSync(ROOT_HTML_PATH, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const webHtml = fs.readFileSync(WEB_PATH, "utf8");
const webScript = webHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const desktopJs = fs.readFileSync(DESKTOP_JS, "utf8");

/* ---------------- 抽取工具（与既有用例同一套路） ---------------- */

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
/* `window.__yxXxx = function (...) { ... };` 形态的函数（desktop.js 里全是这种写法） */
function extractAssignedFunction(src, prop) {
  const marker = "window." + prop + " = function";
  const a = src.indexOf(marker);
  assert.ok(a >= 0, "window." + prop + " not found");
  const i = src.indexOf("{", a);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(a, j + 1) + ";";
    }
  }
  throw new Error("unbalanced braces for window." + prop);
}
function extractVar(src, name) {
  const m = new RegExp("var " + name + "\\s*=\\s*\\{").exec(src);
  assert.ok(m, "var " + name + " not found");
  const i = src.indexOf("{", m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(m.index, j + 1) + ";";
    }
  }
  throw new Error("unbalanced var " + name);
}
function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, "block start not found: " + startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, "block end not found: " + endMarker);
  return src.slice(a, b + endMarker.length);
}

/* ================= ① 源清理：joname1 v6 整条移除（19 → 18） ================= */

test("1.3.15 ①：五份生产文件的优质源清单都是 18 个，joname6 的键 / 分支 / 地址一处不剩", () => {
  const files = [HTML_PATH, ROOT_HTML_PATH, WEB_PATH, ANDROID_WWW, ANDROID_ASSETS];
  for (const p of files) {
    const s = fs.readFileSync(p, "utf8");
    const block = extractBlock(s, "var QUALITY_SOURCES = [", "\n];");
    const keys = Array.from(block.matchAll(/\{key:"([a-z0-9]+)"/g)).map((m) => m[1]);
    assert.equal(keys.length, 18, p + " 实时源不是 18 个：" + keys.length);
    assert.ok(!keys.includes("jonamev6"), p + " 清单里还有 jonamev6");
    assert.ok(!s.includes("JONAME_V6_URL"), p + " 还留着 JONAME_V6_URL 常量");
    assert.ok(!s.includes("joname1/BestCFip/main/ipv6.txt"), p + " 还留着 joname1 v6 地址");
    assert.ok(!s.includes('if(key==="jonamev6")'), p + " 还留着 jonamev6 分支");
  }
});

test("1.3.15 ①：面板 / README / SYNC-RULES 的实时源口径都改成 18（不再出现「19 个实时源」）", () => {
  for (const [name, s] of [["桌面渲染器", rendererHtml], ["网页版", webHtml]]) {
    assert.ok(s.includes("18 个实时源") || s.includes("18 个分运营商实时源"), name + " 面板没写 18 个");
    assert.ok(!s.includes("19 个实时源"), name + " 面板还写着 19 个实时源");
    assert.ok(!s.includes("19 个分运营商实时源"), name + " 面板还写着 19 个分运营商实时源");
  }
  const readme = fs.readFileSync(README_PATH, "utf8");
  assert.ok(readme.includes("删 joname1 v6（优质库实时源 19 → 18"), "README 没记这次移除");
  const sync = fs.readFileSync(SYNC_PATH, "utf8");
  assert.ok(sync.includes("QUALITY_SOURCES` 19 → 18"), "SYNC-RULES 没记这次移除");
});

/* ================= ② 上游归组 ================= */

function loadRenderHelpers(src) {
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext([
    extractVar(src, "QUALITY_UPSTREAM_GROUPS"),
    extractFunction(src, "qualityUpstreamOf"),
    extractFunction(src, "slash24Of"),
    extractFunction(src, "pruneEntriesBySlash24"),
    "var PRUNE_PER24_DEFAULT = 2;",
  ].join("\n"), sandbox);
  return sandbox;
}

test("1.3.15 ②：上游组只有 leilaomi-cml（leilaomi + cml090227）与 lzj 两组，其它源各算各的", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const H = loadRenderHelpers(src);
    assert.equal(H.qualityUpstreamOf("leilaomi"), "leilaomi-cml", name);
    assert.equal(H.qualityUpstreamOf("cml090227"), "leilaomi-cml", name);
    assert.equal(H.qualityUpstreamOf("lzj"), "lzj", name);
    for (const k of ["dustinwin", "wetest", "cfyes", "vps789", "cf090227", "liaowan", "yilovezy",
      "lancelot", "uouin", "vvhan", "yuanxiawan", "ipdbapi", "cleanip", "cfhub", "nirevil", "jonamev6", ""]) {
      assert.equal(H.qualityUpstreamOf(k), null, name + " " + (k || "(空)") + " 不该有上游组");
    }
    /* /24 交叉打分：同组两个源只算一个上游，真正两个上游的 IP 应该赢 */
    const entries = [
      { ip: "104.18.9.10", src: "leilaomi", srcUpstream: "leilaomi-cml" },
      { ip: "104.18.9.10", src: "cml090227", srcUpstream: "leilaomi-cml" },
      { ip: "104.18.9.20", src: "leilaomi", srcUpstream: "leilaomi-cml" },
      { ip: "104.18.9.20", src: "lzj", srcUpstream: "lzj" },
    ];
    const out = H.pruneEntriesBySlash24(entries, 1);
    assert.equal(out.kept, 1, name);
    assert.equal(out.entries[0].ip, "104.18.9.20", name + "：同上游被拆成两分，把真多源 IP 挤掉了");
  }
  /* 接线：fetchQualityLive 用 qualityUpstreamOf 写 e.srcUpstream，不再读 src.upstream */
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(src.includes("var upKey=qualityUpstreamOf(src.key);"), name + " fetchQualityLive 没接上游归组");
    assert.ok(!src.includes("if(src.upstream) e.srcUpstream=src.upstream;"), name + " 还在读旧的 src.upstream");
  }
});

/* ================= ③ wetest / cfyes / cfhub ================= */

function loadParsers(src) {
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext([
    extractFunction(src, "isIPv4"),
    extractFunction(src, "parseWettestHtml"),
    extractFunction(src, "cfyesEntries"),
    extractFunction(src, "cfhubLine"),
    extractFunction(src, "parseCfhubPools"),
    extractFunction(src, "normalizeIpAny"),
    extractFunction(src, "isIpTextV6"),
    extractFunction(src, "normalizeIpV6"),
    extractBlock(src, "function parsePoolText(", "  return {entries:entries, cidrs:cidrs, invalid:invalid, invalidV6:invalidV6, netZero:netZero};\n}"),
    extractFunction(src, "carrierTagOf"),
    "var CARRIER_TAG_INFO = " + JSON.stringify({ CTCC: 1, CUCC: 1, CMCC: 1 }) + ";",
  ].join("\n"), sandbox);
  return sandbox;
}

const WETEST_HTML = '<table>'
  + '<tr><td>移动</td><td data-label="优选地址">104.16.1.1</td></tr>'
  + '</table>';

test("1.3.15 ③：wetest 两侧统一 ip && op——只有 IP、认不出运营商的行不收（0 行就抛错）", () => {
  const noOp = '<table><tr><td>优选A</td><td data-label="优选地址">104.16.1.1</td></tr></table>';
  for (const [name, src, isArray] of [["桌面", rendererScript, false], ["网页版", webScript, true]]) {
    const P = loadParsers(src);
    assert.throws(() => P.parseWettestHtml(noOp), /微测网：未解析到任何优选地址/, name + " 没把无运营商的行跳过");
    const ok = P.parseWettestHtml(WETEST_HTML);
    const text = Array.isArray(ok) ? ok.join("\n") : ok;
    assert.equal(text, "104.16.1.1#CMCC", name + " 正常行应带运营商标签");
    assert.equal(isArray, Array.isArray(ok), name + " 返回值形态保持原样（桌面字符串 / 网页数组）");
  }
});

test("1.3.15 ③：cfyes 两侧防御性 toUpperCase——小写 cm / cu / ct 也能匹配运营商", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const P = loadParsers(src);
    const out = P.cfyesEntries({ info: [
      { ip: "104.16.2.1", line: "cm" },
      { ip: "104.16.2.2", line: "CU" },
      { ip: "104.16.2.3", line: " ct " },
      { ip: "104.16.2.4", line: "xx" },
    ] });
    const lines = String(out).split("\n");
    assert.deepEqual(lines, ["104.16.2.1#CMCC", "104.16.2.2#CUCC", "104.16.2.3#CTCC", "104.16.2.4"], name);
  }
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(/map\[String\(it\.line==null\? "" : it\.line\)\.trim\(\)\.toUpperCase\(\)\]/.test(src),
      name + " cfyes 的 line 匹配没有 toUpperCase");
  }
});

test("1.3.15 ③：cfhub 的 published 与 national v4 两道硬跳过保留（本版不许删）", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const fn = extractFunction(src, "parseCfhubPools");
    assert.ok(fn.includes("if(!p || p.published!==true){ skipped++; return; }"), name + " published 硬跳过被删了");
    assert.ok(fn.includes('isp==="other" || (isp==="national" && fam===4)'), name + " national v4 硬跳过被删了");
    /* 行为：national v4 即使 published 也被跳过；published:false 跳过；chinanet v4 保留。
       parsePoolText 用桩（只按行拆 IP#标签），真正的文本解析由 v1313 用例覆盖。 */
    const sandbox = { console };
    vm.createContext(sandbox);
    vm.runInContext([
      extractFunction(src, "isIPv4"),
      extractVar(src, "CFHUB_ISP_CARRIER"),
      extractFunction(src, "cfhubLine"),
      extractFunction(src, "parseCfhubPools"),
      "function normalizeIpAny(s){ s=String(s==null?'' : s).trim(); return isIPv4(s)? s : null; }",
      "function parsePoolText(text){ var entries=[]; String(text).split(/\\r?\\n/).forEach(function(l){ l=l.trim(); if(!l) return; var p=l.split('#'); if(isIPv4(p[0])) entries.push({ip:p[0], region:null, port:null, carrier:null}); }); return {entries:entries, invalid:0, invalidV6:0}; }",
    ].join("\n"), sandbox);
    const parsed = sandbox.parseCfhubPools({ pools: [
      { isp: "national", family: 4, published: true, ips: [{ ip: "104.16.3.1" }] },
      { isp: "national", family: 6, published: true, ips: [{ ip: "2606:4700::3" }] },
      { isp: "other", family: 4, published: true, ips: [{ ip: "104.16.3.2" }] },
      { isp: "chinanet", family: 4, published: false, ips: [{ ip: "104.16.3.3" }] },
      { isp: "chinanet", family: 4, published: true, ips: [{ ip: "104.16.3.4" }] },
    ] });
    const ips = parsed.entries.map((e) => e.ip);
    assert.ok(ips.includes("104.16.3.4"), name + " published 的 chinanet v4 应保留");
    assert.ok(!ips.includes("104.16.3.1"), name + " national v4 应按硬跳过丢弃");
    assert.ok(!ips.includes("104.16.3.2"), name + " other 应跳过");
    assert.ok(!ips.includes("104.16.3.3"), name + " published:false 应跳过");
    assert.equal(parsed.skipped, 3, name + " skipped 应记 3 个（national v4 / other / published:false；national v6 照收）");
  }
});

/* ================= ④ 稳定性复测 ================= */

function loadStability(src) {
  const sandbox = {
    console, Math,
    window: {},
    log: () => {},
    renderRanking: () => {},
  };
  vm.createContext(sandbox);
  sandbox.$ = (id) => ({ value: id === "expPort" ? "443" : "" });
  vm.runInContext([
    extractFunction(src, "normalizePort"),
    extractFunction(src, "urlHostOf"),
    extractFunction(src, "isIpTextV6"),
    extractFunction(src, "normalizeIpV6"),
    "var STAB_ROUNDS_DEFAULT = 1;",
    /* 1.3.16：桌面渲染器删掉了零调用的 stabilityRoundsVal（P4，实际轮数由 desktop.js 的
       __yxStabilityRounds 直读并夹紧）；纯函数口径只从网页版抽一份，两侧同一套定义。 */
    extractFunction(webScript, "stabilityRoundsVal"),
    extractFunction(src, "stabilityPctOf"),
    extractFunction(src, "stabilityCandidatesOf"),
    extractFunction(src, "stabTagHtml"),
    extractFunction(src, "copyPortOf"),
    extractFunction(webScript, "copyWithPortOn"),
    extractFunction(src, "copyAddrOf"),
  ].join("\n"), sandbox);
  return sandbox;
}

test("1.3.15 ④：稳定性百分比口径——成功轮数 / 总轮数，0 轮 = 关闭返回 null，越界夹紧", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const H = loadStability(src);
    assert.equal(H.stabilityPctOf(1, 1), 100);
    assert.equal(H.stabilityPctOf(0, 1), 0);
    assert.equal(H.stabilityPctOf(2, 4), 50);
    assert.equal(H.stabilityPctOf(3, 3), 100);
    assert.equal(H.stabilityPctOf(9, 3), 100, name + " 成功数不许超过轮数");
    assert.equal(H.stabilityPctOf(-2, 3), 0);
    assert.equal(H.stabilityPctOf(1, 0), null, name + " 0 轮应返回 null（关闭）");
  }
});

test("1.3.15 ④：候选只认「下载测速通过」（r.ok 且有 r.dl > 0），网页版没有下载段时为空", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const H = loadStability(src);
    const byIp = new Map([
      ["1.1.1.1", { ip: "1.1.1.1", ok: true, dl: 12 }],
      ["1.1.1.2", { ip: "1.1.1.2", ok: true, dl: 0 }],
      ["1.1.1.3", { ip: "1.1.1.3", ok: true }],
      ["1.1.1.4", { ip: "1.1.1.4", ok: false, dl: 30 }],
    ]);
    const list = Array.from(H.stabilityCandidatesOf(byIp), (r) => r.ip);
    assert.deepEqual(list, ["1.1.1.1"], name);
  }
});

test("1.3.16 ④：桌面渲染器不再有零调用的 stabilityRoundsVal；轮数 0–5 夹紧由 desktop.js 桥接负责", () => {
  assert.ok(!/function stabilityRoundsVal\s*\(/.test(rendererScript), "桌面渲染器还留着零调用的 stabilityRoundsVal");
  assert.ok(!rendererScript.includes("STAB_ROUNDS_DEFAULT"), "桌面渲染器还留着只服务死代码的 STAB_ROUNDS_DEFAULT");
  const H = loadStability(webScript);
  assert.equal(H.stabilityRoundsVal(), 1, "网页版没有桥接，口径默认 1 轮");
  const sb = { DS: {}, window: {} };
  vm.createContext(sb);
  vm.runInContext(extractAssignedFunction(desktopJs, "__yxStabilityRounds"), sb);
  assert.equal(sb.window.__yxStabilityRounds(), 1, "未设置时默认 1 轮");
  sb.DS.stabilityRounds = 3;
  assert.equal(sb.window.__yxStabilityRounds(), 3);
  sb.DS.stabilityRounds = 9;
  assert.equal(sb.window.__yxStabilityRounds(), 5, "最多 5 轮");
  sb.DS.stabilityRounds = -2;
  assert.equal(sb.window.__yxStabilityRounds(), 0, "0 = 关闭");
  sb.DS.stabilityRounds = "abc";
  assert.equal(sb.window.__yxStabilityRounds(), 1, "非法值回落默认");
});

test("1.3.15 ④：稳定标签只展示、标题写明不参与判定；档位越高颜色越差", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const H = loadStability(src);
    assert.equal(H.stabTagHtml({}), "", name + " 没数据不该出标签");
    const good = H.stabTagHtml({ stab: { rounds: 2, ok: 2, pct: 100 } });
    const mid = H.stabTagHtml({ stab: { rounds: 4, ok: 2, pct: 50 } });
    assert.ok(good.includes("稳定 100%"), name);
    assert.ok(mid.includes("稳定 50%"), name);
    assert.ok(good.includes("var(--good)"), name + " 100% 应绿色");
    assert.ok(mid.includes("var(--bad)"), name + " <60% 应红色");
    /* 1.3.15 评审修复：黄带断言（P2 注记：60–89% 仅 ≥3 轮可达，默认 1 轮无黄带）+ 未完成态断言（P1） */
    const yellow = H.stabTagHtml({ stab: { rounds: 4, ok: 3, pct: 75 } });
    assert.ok(yellow.includes("稳定 75%"), name + " 75% 应显示");
    assert.ok(yellow.includes("#f5b84c"), name + " 60–89% 应黄色");
    const aborted = H.stabTagHtml({ stab: { rounds: 5, ok: 2, pct: null, state: "aborted" } });
    assert.ok(aborted.includes("未完成"), name + " 中途停止应标未完成");
    assert.ok(!aborted.includes("稳定 40%"), name + " 未完成不得显示半成品百分比");
    assert.ok(aborted.includes("var(--dim)"), name + " 未完成用灰色");
    assert.ok(good.includes("不参与保留名单与排序判定"), name + " 标题要写清只作参考");
  }
});

test("1.3.15 ④：桌面阶段函数按轮数复测、写 r.stab 与 byIp 条目，不碰 att/fail（行为级）", async () => {
  assert.ok(desktopJs.includes("window.__yxStabilityStage = function"), "desktop.js 缺 __yxStabilityStage");
  assert.ok(desktopJs.includes("window.__yxStabilityRounds = function"), "desktop.js 缺 __yxStabilityRounds");
  const fn = extractAssignedFunction(desktopJs, "__yxStabilityStage");
  /* 阶段函数内部只写 stab：不许动 att / fail / edgePool / 排序输入 */
  assert.ok(!/\.att\s*=/.test(fn), "稳定性段不许改 att（会影响丢包率与保留）");
  assert.ok(!/\.fail\s*=/.test(fn), "稳定性段不许改 fail");
  assert.ok(!/edgePool/.test(fn), "稳定性段不许动边缘池");

  const probes = [];
  const logs = [];
  const byIp = new Map([
    ["1.1.1.1", { ip: "1.1.1.1", ok: true, dl: 20, att: 3, fail: 0 }],
    ["1.1.1.2", { ip: "1.1.1.2", ok: true, dl: 8, att: 3, fail: 0 }],
  ]);
  const sandbox = {
    console, Math, Promise,
    window: {},
    DS: { stabilityRounds: 2 },
    log: (m, lv) => logs.push({ m, lv }),
    renderRanking: () => {},
    probeOnce: async (ip) => {
      probes.push(ip);
      /* 1.1.1.1 两轮都通；1.1.1.2 只通一轮 */
      const mine = probes.filter((x) => x === ip).length;
      return (ip === "1.1.1.1" || mine === 1) ? 30 : null;
    },
    stabilityCandidatesOf: (map) => Array.from(map.values()).filter((r) => r && r.ok && r.dl > 0),
    stabilityPctOf: (ok, rounds) => (rounds > 0 ? Math.round(Math.min(rounds, ok) / rounds * 100) : null),
  };
  vm.createContext(sandbox);
  vm.runInContext(extractAssignedFunction(desktopJs, "__yxStabilityRounds") + "\n" + fn, sandbox);
  const signal = { aborted: false };
  await sandbox.window.__yxStabilityStage(byIp, signal);
  assert.equal(probes.length, 4, "2 个候选 × 2 轮 = 4 次短探测");
  const a = byIp.get("1.1.1.1"), b = byIp.get("1.1.1.2");
  assert.deepEqual({ rounds: a.stab.rounds, ok: a.stab.ok, pct: a.stab.pct }, { rounds: 2, ok: 2, pct: 100 });
  assert.deepEqual({ rounds: b.stab.rounds, ok: b.stab.ok, pct: b.stab.pct }, { rounds: 2, ok: 1, pct: 50 });
  assert.equal(a.att, 3, "不许改 att"); assert.equal(a.fail, 0, "不许改 fail");
  assert.ok(logs.some((x) => x.m.includes("稳定性复测完成")), "完成日志缺失");
});

test("1.3.15 ④：稳定性轮的三个约束——0 轮不探测、无候选跳过、停止后不再开新 IP", async () => {
  const fn = extractAssignedFunction(desktopJs, "__yxStabilityStage");
  const roundsFn = extractAssignedFunction(desktopJs, "__yxStabilityRounds");
  async function run(ds, byIp, signal) {
    const probes = [], logs = [];
    const sandbox = {
      console, Math, Promise, window: {}, DS: ds,
      log: (m) => logs.push(m), renderRanking: () => {},
      probeOnce: async (ip) => { probes.push(ip); return 20; },
      stabilityCandidatesOf: (map) => Array.from(map.values()).filter((r) => r && r.ok && r.dl > 0),
      stabilityPctOf: (ok, r) => (r > 0 ? Math.round(ok / r * 100) : null),
    };
    vm.createContext(sandbox);
    vm.runInContext(roundsFn + "\n" + fn, sandbox);
    await sandbox.window.__yxStabilityStage(byIp, signal || { aborted: false });
    return { probes, logs };
  }
  const one = new Map([["1.1.1.1", { ip: "1.1.1.1", ok: true, dl: 5 }]]);
  let r = await run({ stabilityRounds: 0 }, one, { aborted: false });
  assert.equal(r.probes.length, 0, "0 轮必须不探测");
  assert.ok(r.logs.some((m) => m.includes("已关闭")));
  r = await run({ stabilityRounds: 2 }, new Map([["1.1.1.1", { ip: "1.1.1.1", ok: true }]]), { aborted: false });
  assert.equal(r.probes.length, 0, "没有下载通过的候选不该探测");
  assert.ok(r.logs.some((m) => m.includes("没有下载测速通过的候选")));
  r = await run({ stabilityRounds: 2 }, one, { aborted: true });
  assert.equal(r.probes.length, 0, "已停止时不再开新探测");
});

test("1.3.15 ④：稳定性复测中途停止——在飞候选不写半成品百分比、标未完成、不计完成（行为级，评审修复 P1）", async () => {
  const fn = extractAssignedFunction(desktopJs, "__yxStabilityStage");
  const roundsFn = extractAssignedFunction(desktopJs, "__yxStabilityRounds");
  const probes = [], logs = [];
  const signal = { aborted: false };
  const byIp = new Map([["1.1.1.1", { ip: "1.1.1.1", ok: true, dl: 20 }]]);
  const sandbox = {
    console, Math, Promise, window: {}, DS: { stabilityRounds: 5 },
    log: (m, lv) => logs.push({ m, lv }), renderRanking: () => {},
    probeOnce: async (ip) => {
      probes.push(ip);
      /* 前 2 轮成功，第 2 轮返回后点停止；后 3 轮应被每轮步骤的 aborted 检查拦下 */
      if (probes.length === 2) signal.aborted = true;
      return 30;
    },
    stabilityCandidatesOf: (map) => Array.from(map.values()).filter((r) => r && r.ok && r.dl > 0),
    stabilityPctOf: (ok, r) => (r > 0 ? Math.round(ok / r * 100) : null),
  };
  vm.createContext(sandbox);
  vm.runInContext(roundsFn + "\n" + fn, sandbox);
  await sandbox.window.__yxStabilityStage(byIp, signal);
  assert.equal(probes.length, 2, "停止后不再开新探测");
  const r = byIp.get("1.1.1.1");
  assert.equal(r.stab.state, "aborted", "中途停止应标未完成态");
  assert.equal(r.stab.pct, null, "未完成不得写半成品百分比");
  assert.equal(r.stab.ok, 2, "已跑轮数如实保留");
  assert.equal(r.stab.rounds, 5, "总轮数如实保留");
  assert.ok(logs.some((x) => x.m.includes("只测了 0/1 个")), "完成数不得把未完成候选计入");
  assert.ok(!logs.some((x) => x.m.includes("稳定性复测完成")), "中途停止不得记完成日志");
});

test("1.3.15 ④：接线顺序——下载段 → 稳定性段 → WS 段，且停止分支在写 runs 之前", () => {
  const dl = rendererScript.indexOf("__yxDownloadStage(done.byIp, ctrl.signal)");
  const stab = rendererScript.indexOf("__yxStabilityStage(done.byIp, ctrl.signal)");
  const ws = rendererScript.indexOf("__yxWsProbeStage(wsKept, ctrl.signal)");
  const unshift = rendererScript.indexOf("runs.unshift({");
  assert.ok(dl > 0 && stab > 0 && ws > 0 && unshift > 0, "接线锚点缺失");
  assert.ok(dl < stab && stab < ws, "顺序必须是 下载 → 稳定性 → WS");
  assert.ok(ws < unshift, "写完 runs 之前不能漏掉 WS 段");
  assert.ok(desktopJs.includes("stabilityCandidatesOf(byIp)"), "桌面阶段函数没用渲染器的候选判定");
  /* 桌面版页有轮数下拉、DS 有默认值、读设置与回填都接上 */
  assert.ok(desktopJs.includes("stabilityRounds: 1"), "DS 默认轮数应为 1");
  assert.ok(desktopJs.includes('id="yxStabRounds"'), "桌面版页缺轮数下拉");
  assert.ok(desktopJs.includes('DS.stabilityRounds = Math.min(5, Math.max(0, Math.round(num("yxStabRounds", 1))));'),
    "读设置时没夹紧 0–5");
  assert.ok(desktopJs.includes('set("yxStabRounds", DS.stabilityRounds);'), "界面没回填轮数");
});

/* ================= ⑤ 停止保留结果 ================= */

test("1.3.15 ⑤：finishStoppedRun 接手四处停止分支，结果定版可看可导但绝不写历史", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const fn = extractFunction(src, "finishStoppedRun");
    assert.ok(fn.includes('phase="stopped"'), name);
    assert.ok(fn.includes("computeGroups(results"), name + " 停止后要按已测结果算保留名单");
    assert.ok(fn.includes("runMeta={total:results.length"), name + " 统计卡片要按已测条数显示");
    assert.ok(fn.includes("renderAll()"), name);
    assert.ok(fn.includes("本轮不写入历史"), name + " 日志要写明不写历史");
    assert.ok(!fn.includes("runs.unshift"), name + " 停止分支不许写 runs");
    assert.ok(!fn.includes("saveState"), name + " 停止分支不许把结果存进历史状态");
    assert.ok(!fn.includes("__yxDesktopAfterRun"), name + " 停止分支不许发通知/自动推送");
  }
  /* 桌面四处：筛选 / 精测 / 下载+稳定性 / WS；网页两处：筛选 / 精测 */
  assert.ok(rendererScript.includes('finishStoppedRun("筛选阶段")'));
  assert.ok(rendererScript.includes('finishStoppedRun("精测阶段")'));
  assert.ok(rendererScript.includes('finishStoppedRun("下载 / 稳定性复测段")'));
  assert.ok(rendererScript.includes('finishStoppedRun("WS 握手探测段")'));
  assert.ok(webScript.includes('finishStoppedRun("筛选阶段")'));
  assert.ok(webScript.includes('finishStoppedRun("精测阶段")'));
});

test("1.3.15 ⑤：结果页有「已手动停止」提示位，五份文件都带，随 phase 显示/隐藏", () => {
  for (const p of [HTML_PATH, ROOT_HTML_PATH, WEB_PATH, ANDROID_WWW, ANDROID_ASSETS]) {
    const s = fs.readFileSync(p, "utf8");
    assert.ok(s.includes('id="stoppedNotice"'), p + " 缺停止提示位");
  }
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(src.includes('if(phase==="stopped" && results.length){'), name + " 提示位没按停止状态显示");
    assert.ok(src.includes("已手动停止：下面是停止前已测完的"), name + " 提示文案缺失");
    assert.ok(src.includes('snEl.classList.add("hidden")'), name + " 非停止状态要收起提示");
  }
});

/* ================= ⑥ 复制默认带端口 ================= */

test("1.3.15 ⑥：复制地址默认带端口——自带端口优先、没有按 443、IPv6 包方括号", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const H = loadStability(src);
    assert.equal(H.copyAddrOf({ ip: "1.1.1.1" }), "1.1.1.1:443", name + " 默认端口应为 443");
    assert.equal(H.copyAddrOf({ ip: "1.1.1.1", port: 2053 }), "1.1.1.1:2053", name + " 自带端口优先");
    assert.equal(H.copyAddrOf({ ip: "2606:4700::1", port: 8443 }), "[2606:4700::1]:8443", name + " IPv6 要方括号");
    assert.equal(H.copyAddrOf({ ip: "2606:4700::1" }), "[2606:4700::1]:443", name);
    H.$ = (id) => ({ value: id === "expPort" ? "8880" : "" });
    assert.equal(H.copyAddrOf({ ip: "1.1.1.1" }), "1.1.1.1:8880", name + " 没有自带端口时用导出页默认端口");
    /* 结果行的复制按钮必须走 copyAddrOf，不能再直接复制裸 IP */
    const row = extractFunction(src, "resultRow");
    assert.ok(/data-copy="'\+esc\(copyAddrOf\(r\)\)/.test(row), name + " 结果行复制按钮没接 copyAddrOf");
    assert.ok(!/data-copy="'\+esc\(r\.ip\)/.test(row), name + " 结果行还在复制裸 IP");
  }
});

/* ================= ⑦ 版本与发版纪律 ================= */

test("1.3.15 ⑦：桌面 1.3.16 / 网页版 v37 / 安卓 1.3.4（versionCode 8）", () => {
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
  const apkg = JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8"));
  assert.equal(apkg.version, VH.androidVersion);
  assert.ok(fs.readFileSync(README_PATH, "utf8").includes("v" + VH.pkgVersion));
  assert.ok(fs.readFileSync(SYNC_PATH, "utf8").includes("桌面版 " + VH.pkgVersion));
});

test("1.3.15 ⑦：安卓 www / assets 已按新徽标与本次改动同步，且不带桌面专属面板", () => {
  for (const p of [ANDROID_WWW, ANDROID_ASSETS]) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes(VH.badge), p + " 未同步新徽标");
    assert.ok(html.includes("18 个实时源"), p + " 未同步源清理");
    assert.ok(!html.includes('{key:"jonamev6"'), p + " 还留着 jonamev6 源键");
    assert.ok(html.includes('id="stoppedNotice"'), p + " 缺停止提示位");
    assert.ok(html.includes("copyAddrOf"), p + " 未同步复制带端口");
    assert.ok(!html.includes('id="yxRouteBar"'), p + " 安卓副本不应带桌面专属路由面板");
  }
});

/* 1.3.15 评审修复（F1）：同 v1314 文件——原来写死 "1.3.14" / "1.3.2"，发版回写后必红；改成不变量（见该文件注释）。 */
test("1.3.15 ⑦：updates.json 版本不超前于开发版本（不变量），.github 副本口径合法且不超前", () => {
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
  const apkg = JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8")).version;
  assert.match(up.android.version, /^\d+\.\d+\.\d+$/, "android 清单版本应为合法 semver");
  assert.ok(up.android.downloadUrl.match(new RegExp("youxuan-android-" + up.android.version.replace(/\./g,"\\.") + "-(?:release|debug)\\.apk$")), "android 下载地址必须与清单版本一致");
  assert.ok(cmp(up.android.version, apkg) <= 0, "android 清单版本不能超前于 android-app/package.json");
  /* GitHub App 没有 workflows 权限：本版只改 ci/ 正本，.github 副本由发版前人工覆盖。
     #131：把「副本新鲜度」从写死 1.3.14 改成不依赖本机时钟的不变量——
     ① 口径版本不得低于 updates.json 里的上一发版版本（发版回写后下界自动抬高）；
     ② 低于当前版本时必须正好等于上一发版版本（不许停在更早的旧口径）；
     ③ 去掉头部 # 注释后的正文必须与 ci 正本逐字节一致（构建步骤自 1.3.7 起没变）。 */
  const lastReleased = up.windows.version;
  const wf = fs.readFileSync(WORKFLOW, "utf8");
  /* 正本头部三端版本不写死：解析后分别与 package.json / 网页版 title / android-app/package.json 比对，下版改版本号时自动跟随。 */
  const wm = wf.match(/当前口径：(\d+\.\d+\.\d+)（网页版 v(\d+) \/ 安卓 (\d+\.\d+\.\d+)）/);
  assert.ok(wm, "工作流正本缺少合法的「当前口径：X.Y.Z（网页版 vNN / 安卓 X.Y.Z）」三端声明");
  assert.equal(wm[1], pkg.version, "工作流正本头部桌面版没跟进 package.json");
  assert.equal(wm[2], webHtml.match(/<title>在线优选静态版 v(\d+)<\/title>/)[1], "工作流正本头部网页版没跟进 youxuan/index.html");
  assert.equal(wm[3], apkg, "工作流正本头部安卓版没跟进 android-app/package.json");
  const gh = fs.readFileSync(path.join(ROOT, "..", ".github", "workflows", "ci-and-build.yml"), "utf8");
  const m = gh.match(/当前口径：(\d+\.\d+\.\d+)（网页版 v(\d+) \/ 安卓 (\d+\.\d+\.\d+)）/);
  assert.ok(m, ".github 副本缺少合法的「当前口径：X.Y.Z（网页版 vNN / 安卓 X.Y.Z）」三端声明");
  assert.ok(cmp(m[1], lastReleased) >= 0, ".github 副本口径低于上一发版版本 " + lastReleased + "，说明发版前没覆盖");
  assert.ok(cmp(m[1], pkg.version) <= 0, ".github 副本口径不能超前于 package.json 当前版本");
  if (cmp(m[1], pkg.version) !== 0) {
    assert.equal(cmp(m[1], lastReleased), 0, ".github 副本低于当前版本时必须正好是上一发版版本 " + lastReleased + "，不能停在更早口径");
  }
  /* 只剥掉开头的连续 # 注释行与空行（头部说明块），其余逐字节比对：正文里若单侧加了 # 行也应被发现。 */
  const bodyOf = (text) => {
    const lines = text.split(/\n/);
    let i = 0;
    while (i < lines.length && (lines[i].startsWith("#") || lines[i].trim() === "")) i++;
    return lines.slice(i).join("\n").trim();
  };
  /* 1.3.17：工作流正文（android job 的 release 签名）也变了；GitHub App 没有 workflows 权限，
     只能等 Lei 把正本覆盖到 .github。正文不一致时只允许停在「上一发版口径」，别把过期版本放过去。 */
  if (bodyOf(gh) !== bodyOf(wf)) {
    assert.equal(cmp(m[1], lastReleased), 0, ".github 副本正文与正本不一致时，口径必须正好是上一发版版本 " + lastReleased + "（等人工覆盖）");
  }
});

test("1.3.15 ⑦：package.json 的 test 脚本已收录本文件", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  assert.ok(pkg.scripts.test.includes("test/v1315-review.test.js"), "test 脚本未补 v1315");
});

/* ================= ⑧ 评审要求的注释清理 ================= */

test("1.3.15 ⑧：test/v1312-review.test.js 文件头不再写死 1.3.12 / v33 / 1.3.0", () => {
  const s = fs.readFileSync(V1312_TEST, "utf8");
  const head = s.split("*/")[0];
  assert.ok(!head.includes("桌面版 1.3.12 / 网页版 v33 / 安卓 1.3.0"), "过期文件头还在");
  assert.ok(head.includes("1.3.12 起的评审收尾用例"), "文件头没改成不带历史版本号的写法");
});
