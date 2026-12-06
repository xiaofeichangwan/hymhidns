/**
 * test/v135-n1-n9.test.js — 桌面版 1.3.5 / 网页版 v31：BUG 复盘 N1–N9
 *
 * 覆盖：N1 WS 429/503/504 改判 ok:null + 排名行显示 wsCode；N2 待测数量文案；
 * N3 edgePromoted 持久化；N4 历史快照补 wsOk/wsCode/colo；N5 源健康面板；
 * N6 网页版保留最低下载去掉线路速度兜底；N7 IPv6 行计入无效；N8 恢复默认设置
 * 分按钮；N9 历史 run diff + 时间范围切换。
 * 渲染器函数从交付文件原样抽出（v30-phase2.test.js 的套路）；共享改动同时
 * 断言网页版部署文件（~/workspace/hymhidns-deploy/youxuan/index.html）里有
 * 同款改动；probe.js 的改判另见 test/ws-probe.test.js 的判定矩阵。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const HTML_PATH = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML_PATH = path.join(ROOT, "index.html");
/* 网页版部署文件的路径：默认取本仓 youxuan/index.html（CI 与本机都成立）。
   以前写死作者本机 /home/hatch/workspace/hymhidns-deploy 的绝对路径，
   除作者机器以外一律 ENOENT；要验别的部署产物时用 WEB_PATH 环境变量覆盖。 */
const WEB_PATH = process.env.WEB_PATH || path.join(__dirname, "..", "..", "youxuan", "index.html");
const DESKTOP_PATH = path.join(ROOT, "desktop.js");
const RENDERER_DESKTOP_PATH = path.join(ROOT, "renderer", "desktop.js");
const PKG_PATH = path.join(ROOT, "package.json");

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const webHtml = fs.readFileSync(WEB_PATH, "utf8");
const webScript = webHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const desktopJs = fs.readFileSync(DESKTOP_PATH, "utf8");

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

/* ================= N1: WS 改判 + wsCode 显示 ================= */

function loadWsCode() {
  const pieces = ["esc", "wsCodeTagHtml"].map((n) => extractFunction(rendererScript, n));
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

function loadQual135() {
  const names = ["lossOf", "lossPct", "isVerifiedCf", "qualLevel", "qualTagsHtml", "wsCodeTagHtml", "esc"];
  const pieces = names.map((n) => extractFunction(rendererScript, n));
  const sandbox = {
    isTrueCfIp: (ip) => ip === "1.1.1.1",
    pxColoOf: (ip) => (ip === "2.2.2.2" ? "HKG" : null),
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("N1 wsCodeTagHtml：有 wsCode 显示标签，无则为空；转义注入", () => {
  const R = loadWsCode();
  const html = R.wsCodeTagHtml({ ip: "1.1.1.1", wsCode: "rate-limited" });
  assert.ok(html.includes("WS rate-limited"));
  assert.ok(html.includes('class="wstag"'));
  assert.ok(html.includes("只作展示"));
  assert.equal(R.wsCodeTagHtml({ ip: "1.1.1.1" }), "");
  assert.equal(R.wsCodeTagHtml({ ip: "1.1.1.1", wsCode: null }), "");
  assert.equal(R.wsCodeTagHtml({ ip: "1.1.1.1", wsCode: 429 }), "");
  assert.equal(R.wsCodeTagHtml(null), "");
  const evil = R.wsCodeTagHtml({ ip: "1.1.1.1", wsCode: '"><script>alert(1)</script>' });
  assert.ok(!evil.includes("<script>"), "wsCode 必须转义");
});

test("N1 qualLevel：wsCode 不参与判定——rate-limited 与 tunnel-error 都走原有规则", () => {
  const R = loadQual135();
  const base = { ip: "1.1.1.1", ok: true, avg: 800, att: 3, fail: 0 };
  assert.equal(R.qualLevel({ ...base, wsOk: null, wsCode: "rate-limited" }), "usable"); /* 限流不扣分，走弱规则 */
  assert.equal(R.qualLevel({ ...base, wsOk: null, wsCode: "tunnel-error" }), "usable");
  assert.equal(R.qualLevel({ ...base, wsOk: null }), "usable"); /* 无 code 时同前 */
  assert.equal(R.qualLevel({ ...base, wsOk: false, wsCode: "forbidden" }), "wsfail");
  assert.equal(R.qualLevel({ ...base, wsOk: true, wsCode: "ws-101" }), "usable");
  assert.equal(R.qualLevel({ ...base, wsOk: true, fail: 1, att: 5, wsCode: "ws-101" }), null);
});

test("N1 接线：resultRow 调 wsCodeTagHtml、.wstag 样式与说明文案两端一致", () => {
  for (const [name, script, html] of [["桌面", rendererScript, rendererHtml], ["网页", webScript, webHtml]]) {
    /* 1.3.15：稳定性标签插在 WS 返回码与 stack 标签之间，wsCodeTagHtml 仍必须接在行内 */
    assert.ok(script.includes("wsCodeTagHtml(r)+stabTagHtml(r)+stackHtml(r)"), name + " resultRow 未接wsCodeTagHtml/stabTagHtml");
    assert.ok(html.includes(".wstag{"), name + " 缺 .wstag 样式");
    assert.ok(script.includes("只作展示"), name + " 缺 wsCode 只展示说明");
  }
  assert.ok(desktopJs.includes("codeCounts"), "desktop.js WS 完成日志缺 code 分解");
  assert.equal(rendererHtml, fs.readFileSync(ROOT_HTML_PATH, "utf8")); /* 两份副本一致 */
});

/* ================= N2: 待测数量标签改文案（只改文案，不改语义） ================= */

function loadRangeSpec() {
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(rendererScript, "parseRangeSpec"), sandbox);
  return sandbox;
}

test("N2 parseRangeSpec：语义不变——填 100 只测第 100 个，范围/全部照旧", () => {
  const R = loadRangeSpec();
  /* vm 沙箱里返回的数组与本 realm 原型不同，deepEqual 前先展开重建 */
  assert.deepEqual([...R.parseRangeSpec("100", 200).indices], [99]); /* 不是前 100 个 */
  assert.deepEqual([...R.parseRangeSpec("1-50,60", 200).indices],
    Array.from({ length: 51 }, (_, i) => (i < 50 ? i : 59)));
  assert.equal(R.parseRangeSpec("", 200).indices, null);
  assert.equal(R.parseRangeSpec("全部", 200).indices, null);
  assert.deepEqual([...R.parseRangeSpec("101", 100).indices], []); /* 越界单个仍静默丢弃，语义不变 */
  assert.deepEqual([...R.parseRangeSpec("1-200", 100).indices],
    Array.from({ length: 100 }, (_, i) => i)); /* 区间超限仍截断，语义不变 */
});

test("N2 报错文案：用“待测序号”，空结果报错报出池子实际总数", () => {
  const R = loadRangeSpec();
  assert.equal(R.parseRangeSpec("5-3", 200).error, "待测序号「5-3」范围不对（起始不能大于结束）");
  assert.equal(R.parseRangeSpec("0", 200).error, "待测序号「0」不对（序号从 1 开始）");
  assert.equal(R.parseRangeSpec("abc", 200).error, "待测序号「abc」看不懂，按 1-50,60 这样写（填 100 只测第 100 个）");
  /* runTest 空结果报错带总数（静态断言：拼了 entries.length） */
  assert.ok(rendererScript.includes('候选池只有 "+entries.length+" 个'),
    "runTest 空结果报错未报出池子实际总数");
});

test("N2 文案两端一致：标签/placeholder/paramsnote 都改成“待测序号”", () => {
  for (const [name, html] of [["桌面", rendererHtml], ["网页", webHtml]]) {
    assert.ok(html.includes("待测序号范围（如 1-50,60）"), name + " 标签未改");
    assert.ok(html.includes("空 = 全部；填 100 只测第 100 个"), name + " placeholder 未改");
    assert.ok(html.includes("填 100 只测第 100 个，填 1-50,60 测第 1–50 与第 60 个"), name + " paramsnote 未补说明");
    assert.ok(!html.includes("待测数量"), name + " 仍有旧文案“待测数量”");
  }
});

/* ================= N3: edgePromoted 写进持久化 ================= */

function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, "block start not found: " + startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, "block end not found: " + endMarker);
  return src.slice(a, b + endMarker.length);
}

function runEdgePoolLoad135(d) {
  /* N5-E16 后 loadState 末尾多了 loadSrcHealth 调用，块尾锚点改到边缘池 if 的收尾；
     extractBlock 会把 endMarker 也含进来，末尾的 "/* N5" 注释头要去掉再拼函数 */
  const endMark = "    });\n  }\n  /* N5";
  const block = extractBlock(rendererScript,
    "if(Array.isArray(d.edgePool)){",
    endMark);
  const body = block.slice(0, block.length - "\n  /* N5".length);
  /* 1.3.11：loadState 的边缘池过滤从 isIPv4 改成 normalizeIpAny（v4/v6 都收），
     这里注入一个只看地址族形状的桩，用例数据全是 v4，行为与真实现一致 */
  const fn = new Function("d", "normalizeIpAny",
    "var edgePool=[];\n" + body + "\nreturn edgePool;");
  const isIPv4Src = extractFunction(rendererScript, "isIPv4");
  const sb = { Date };
  vm.createContext(sb);
  vm.runInContext(isIPv4Src, sb);
  const normalizeIpAny = (v) => (typeof v === "string" && (sb.isIPv4(v) || (/^[0-9a-f:]+$/i.test(v) && v.indexOf(":") >= 0)) ? v : null);
  return fn.call(null, d, normalizeIpAny);
}

test("N3 collectState：边缘池映射含 edgePromoted（两端一致）", () => {
  for (const [name, script] of [["桌面", rendererScript], ["网页", webScript]]) {
    assert.ok(script.includes("edgePromoted:!!e.edgePromoted"),
      name + " collectState/loadState 未写 edgePromoted");
  }
});

test("N3 边缘池读回：edgePromoted=true 恢复，旧存量缺字段兼容为 false", () => {
  const now = Date.now();
  const d = { edgePool: [
    { ip: "1.1.1.1", region: "HK", att: 5, fail: 1, samples: [800], edgePromoted: true, at: new Date(now).toISOString() },
    { ip: "1.1.1.2", region: null, att: 3, fail: 1, samples: [800], at: new Date(now).toISOString() }, /* 旧存量：缺字段 */
    { ip: "1.1.1.3", region: null, att: 3, fail: 1, samples: [800], edgePromoted: false, at: new Date(now).toISOString() },
    { ip: "1.1.1.4", region: null, att: 3, fail: 1, samples: [800], edgePromoted: 1, at: new Date(now).toISOString() }, /* 非布尔归一化 */
  ] };
  const pool = runEdgePoolLoad135(d);
  assert.equal(pool.length, 4);
  assert.equal(pool[0].edgePromoted, true);
  assert.equal(pool[1].edgePromoted, false); /* 缺字段不报错，默认为 false */
  assert.equal(pool[2].edgePromoted, false);
  assert.equal(pool[3].edgePromoted, true);
});

/* ================= N4: 历史快照补 wsOk/wsCode/colo ================= */

function runSnapshotLoad135(snapshotIn) {
  const block = extractBlock(rendererScript,
    "snapshot:(Array.isArray(r.snapshot)? r.snapshot : []).map(function(x){",
    "        })};");
  const body = block.slice(0, block.lastIndexOf("}")); /* 去掉收尾的 }; 只留 snapshot: ... }) */
  const fn = new Function("r", "REGION_NAMES", "geoNormalize",
    "var out={" + body + "}; return out.snapshot;");
  return fn({ snapshot: snapshotIn }, { HK: "香港", US: "美国", SG: "新加坡" },
    (cc, city) => ({ cc: cc || null, city: city || "" }));
}

test("N4 快照读回：wsOk/wsCode/colo 恢复；旧快照缺字段归一为 null", () => {
  const snap = runSnapshotLoad135([
    { ip: "1.1.1.1", region: "HK", ok: true, avg: 800, samples: [800], att: 3, fail: 1, dl: 10, stack: "ipv4_only", geo: null, wsOk: false, wsCode: "forbidden", colo: "HKG" },
    { ip: "1.1.1.2", region: "US", ok: true, avg: 900, samples: [900], att: 3, fail: 0, dl: null, stack: null, geo: null, wsOk: true, wsCode: "ws-101", colo: null },
    { ip: "1.1.1.3", region: "SG", ok: true, avg: 700, samples: [700], att: 3, fail: 0, dl: null, stack: null, geo: null }, /* 旧快照：缺三字段 */
    { ip: "1.1.1.4", region: "HK", ok: true, avg: 800, samples: [800], att: 3, fail: 0, dl: null, stack: null, geo: null, wsOk: null, wsCode: "tunnel-error", colo: "SIN" },
    null, /* 非法条目兜底 */
  ]);
  assert.equal(snap.length, 5);
  assert.equal(snap[0].wsOk, false);
  assert.equal(snap[0].wsCode, "forbidden");
  assert.equal(snap[0].colo, "HKG");
  assert.equal(snap[1].wsOk, true);
  assert.equal(snap[1].wsCode, "ws-101");
  assert.equal(snap[2].wsOk, null); /* 旧快照缺字段不报错 */
  assert.equal(snap[2].wsCode, null);
  assert.equal(snap[2].colo, null);
  assert.equal(snap[3].wsOk, null); /* 隧道问题 null 原样保留 */
  assert.equal(snap[3].wsCode, "tunnel-error");
  assert.equal(snap[4].wsOk, null);
  assert.equal(snap[4].wsCode, null);
});

test("N4 回填历史：wsOk===false 不得按弱规则标“可用”", () => {
  const R = loadQual135();
  const snap = runSnapshotLoad135([
    { ip: "1.1.1.1", region: "HK", ok: true, avg: 800, samples: [800], att: 3, fail: 0, dl: null, stack: null, geo: null, wsOk: false, wsCode: "forbidden", colo: "HKG" },
    { ip: "1.1.1.1", region: "HK", ok: true, avg: 800, samples: [800], att: 3, fail: 0, dl: null, stack: null, geo: null, wsOk: true, wsCode: "ws-101", colo: "HKG" },
    { ip: "1.1.1.1", region: "HK", ok: true, avg: 800, samples: [800], att: 3, fail: 0, dl: null, stack: null, geo: null }, /* 旧快照：无 WS 结论，弱规则可用 */
  ]);
  assert.equal(R.qualLevel(snap[0]), "wsfail"); /* B7 的根治：WS 失败不再变回可用 */
  assert.equal(R.qualLevel(snap[1]), "usable");
  assert.equal(R.qualLevel(snap[2]), "usable");
});

test("N4 快照体积：每轮 200 条 × 3 字段的增量", () => {
  const mk = (withWs) => {
    const x = { ip: "104.16.0.1", region: "HK", ok: true, avg: 800, samples: [800, 810, 790], att: 3, fail: 0, dl: 12.5, stack: "ipv4_only", geo: null };
    if (withWs) { x.wsOk = true; x.wsCode = "ws-101"; x.colo = "HKG"; }
    return x;
  };
  const before = JSON.stringify(Array.from({ length: 200 }, () => mk(false))).length;
  const after = JSON.stringify(Array.from({ length: 200 }, () => mk(true))).length;
  const delta = after - before;
  console.log("N4 snapshot +200 entries x (wsOk/wsCode/colo): +" + delta + " bytes (" + before + " -> " + after + ")");
  assert.ok(delta > 0 && delta < 20 * 1024, "单轮快照增量应在 20KB 以内，实测 " + delta + " 字节");
});

/* ================= N5: 源健康面板 ================= */

function loadSrcHealth() {
  const names = ["srcFreshness", "markSrcSub", "srcHealthRow", "renderSrcHealth", "srcHealthState", "loadSrcHealth"];
  const pieces = names.map((n) => extractFunction(rendererScript, n));
  const sandbox = {
    SRC_STALE_MS: undefined, /* var 声明在函数外，函数体里读的是同名全局——下面直接注入值 */
    STAT_ROWS: [
      { key: "local", label: "本地文件" }, { key: "paste", label: "粘贴列表" },
      { key: "ipdblib", label: "IPDB 优选库" }, { key: "quality", label: "优质 IP 库" },
      { key: "fofa", label: "FOFA 接入", unconfigured: true },
    ],
    QUALITY_SOURCES: [
      { key: "dustinwin", label: "BestCF 分运营商榜 (DustinWin)" },
      { key: "wetest", label: "微测网 (wetest.vip)" },
      { key: "cfyes", label: "CloudFlareYes (HostMonit)" },
      { key: "vps789", label: "VPS789 开放 API" },
      { key: "cf090227", label: "cf.090227.xyz 三网端点" },
    ],
    srcStats: {},
    esc: (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    fmtTime: (d) => (d && typeof d.getTime === "function" ? d.toISOString() : String(d)),
    console,
  };
  sandbox.$ = (id) => (id === "srcHealthList" ? sandbox.__healthEl : null);
  sandbox.__healthEl = { innerHTML: "" };
  vm.createContext(sandbox);
  /* vm 沙箱有自己的 Date 内建对象：外 realm 的 Date 进去后 instanceof 失效，
     测试里构造日期一律用沙箱的 Date（R.VMDate），断言也用它 */
  sandbox.VMDate = vm.runInContext("Date", sandbox);
  /* SRC_STALE_MS 是 var 声明（不在函数提取范围里），先注入阈值表再跑函数体 */
  vm.runInContext("var SRC_STALE_MS = {ipdblib:6*3600*1000, dustinwin:72*3600*1000, wetest:12*3600*1000, cfyes:7*24*3600*1000};", sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("N5 srcFreshness：阈值按实测节奏——IPDB 6h、DustinWin 72h、wetest 12h、cfyes 7d；未知节奏不判", () => {
  const R = loadSrcHealth();
  const H = 3600 * 1000, D = 24 * H;
  const now = Date.now();
  const at = (msAgo) => new R.VMDate(now - msAgo);
  assert.equal(R.srcFreshness("ipdblib", { lastOkAt: at(5 * H) }, now), "fresh");
  assert.equal(R.srcFreshness("ipdblib", { lastOkAt: at(7 * H) }, now), "stale");
  assert.equal(R.srcFreshness("dustinwin", { lastOkAt: at(71 * H) }, now), "fresh");
  assert.equal(R.srcFreshness("dustinwin", { lastOkAt: at(73 * H) }, now), "stale");
  assert.equal(R.srcFreshness("wetest", { lastOkAt: at(11 * H) }, now), "fresh");
  assert.equal(R.srcFreshness("wetest", { lastOkAt: at(13 * H) }, now), "stale");
  assert.equal(R.srcFreshness("cfyes", { lastOkAt: at(6 * D) }, now), "fresh");
  assert.equal(R.srcFreshness("cfyes", { lastOkAt: at(8 * D) }, now), "stale");
  assert.equal(R.srcFreshness("vps789", { lastOkAt: at(1 * H) }, now), "unknown"); /* 节奏未知，不判 */
  assert.equal(R.srcFreshness("cf090227", { lastOkAt: at(1 * H) }, now), "unknown");
  assert.equal(R.srcFreshness("quality", { lastOkAt: at(1 * H) }, now), "unknown"); /* 聚合源无单一节奏，不判 */
  assert.equal(R.srcFreshness("ipdblib", { lastOkAt: null }, now), "unknown"); /* 从未成功过 */
  assert.equal(R.srcFreshness("ipdblib", {}, now), "unknown");
});

test("N5 markSrcSub：成功写 lastOkAt 并清失败，失败记原因与时间", () => {
  const R = loadSrcHealth();
  R.srcStats.quality = { subs: {} };
  R.markSrcSub("quality", "wetest", false, "http 500");
  assert.equal(R.srcStats.quality.subs.wetest.lastError, "http 500");
  assert.ok(R.srcStats.quality.subs.wetest.lastErrorAt instanceof R.VMDate);
  assert.equal(R.srcStats.quality.subs.wetest.lastOkAt, null);
  R.markSrcSub("quality", "wetest", true);
  assert.ok(R.srcStats.quality.subs.wetest.lastOkAt instanceof R.VMDate);
  assert.equal(R.srcStats.quality.subs.wetest.lastError, null);
  R.markSrcSub("quality", "dustinwin", false, "");
  assert.equal(R.srcStats.quality.subs.dustinwin.lastError, "拉取失败"); /* 空原因兜底 */
  R.markSrcSub("no-such-key", "wetest", true); /* 未知源不抛错 */
});

test("N5 srcHealthState/loadSrcHealth 往返：成功/失败/子源跨重启保留，坏数据归一", () => {
  const R = loadSrcHealth();
  const now = new R.VMDate();
  R.srcStats = {
    ipdblib: { lastOkAt: now, lastError: null, lastErrorAt: null, subs: {} },
    quality: { lastOkAt: null, lastError: "优质 IP 库实时源拉取失败：微测网", lastErrorAt: now,
      subs: { wetest: { lastOkAt: null, lastError: "http 500", lastErrorAt: now } } },
    local: { lastOkAt: null, lastError: null, lastErrorAt: null, subs: {} },
  };
  const saved = R.srcHealthState();
  assert.equal(saved.length, 3);
  /* 读回另一份空状态 */
  const R2 = loadSrcHealth();
  R2.srcStats = {
    ipdblib: { lastOkAt: null, lastError: null, lastErrorAt: null, subs: {}, updated: null },
    quality: { lastOkAt: null, lastError: null, lastErrorAt: null, subs: {}, updated: null },
    local: { lastOkAt: null, lastError: null, lastErrorAt: null, subs: {}, updated: null },
  };
  R2.loadSrcHealth(JSON.parse(JSON.stringify(saved)));
  assert.ok(R2.srcStats.ipdblib.lastOkAt instanceof R2.VMDate);
  assert.equal(R2.srcStats.ipdblib.updated.getTime(), now.getTime()); /* updated 随 lastOkAt 恢复 */
  assert.equal(R2.srcStats.quality.lastError, "优质 IP 库实时源拉取失败：微测网");
  assert.equal(R2.srcStats.quality.subs.wetest.lastError, "http 500");
  /* 未知 key 与坏日期不抛错、不污染 */
  R2.loadSrcHealth([{ key: "no-such", lastOkAt: "not-a-date", lastError: 123, lastErrorAt: "bad" },
    { key: "local", lastOkAt: "not-a-date", lastError: 123, lastErrorAt: "bad" }]);
  assert.equal(R2.srcStats.local.lastOkAt, null);
  assert.equal(R2.srcStats.local.lastError, null);
  R2.loadSrcHealth(null); /* 非数组静默跳过 */
  R2.loadSrcHealth("junk");
});

test("N5 renderSrcHealth：面板含各源上次成功/新鲜度/失败原因与 5 个子源", () => {
  const R = loadSrcHealth();
  const H = 3600 * 1000;
  const now = Date.now();
  const at = (msAgo) => new R.VMDate(now - msAgo);
  R.srcStats = {
    local: { lastOkAt: at(H), lastError: null, lastErrorAt: null, subs: {} },
    paste: { lastOkAt: null, lastError: null, lastErrorAt: null, subs: {} },
    ipdblib: { lastOkAt: at(7 * H), lastError: "IPDB 优选库拉取失败：反代优选", lastErrorAt: at(H), subs: {} },
    quality: { lastOkAt: at(H), lastError: null, lastErrorAt: null,
      subs: { wetest: { lastOkAt: null, lastError: "http 500", lastErrorAt: at(H) } } },
    fofa: { lastOkAt: null, lastError: null, lastErrorAt: null, subs: {} },
  };
  R.renderSrcHealth();
  const html = R.__healthEl.innerHTML;
  assert.ok(html.includes("IPDB 优选库"), "缺 IPDB 行");
  assert.ok(html.includes("已过期"), "IPDB 7h 未成功应标已过期");
  assert.ok(html.includes("IPDB 优选库拉取失败"), "失败原因未显示");
  assert.ok(html.includes("微测网 (wetest.vip)"), "缺优质库子源行");
  assert.ok(html.includes("http 500"), "子源失败原因未显示");
  assert.ok(html.includes("未配置"), "未配置源应标未配置");
  assert.ok(html.includes("未判断"), "从未成功过的源应标未判断");
});

test("N5 口径：失败路径不再写 updated（两端一致），成功路径写 lastOkAt", () => {
  for (const [name, script] of [["桌面", rendererScript], ["网页", webScript]]) {
    assert.ok(!script.includes('st.status="error"; st.updated=new Date()'),
      name + " 仍有失败重写 updated 的语句");
    assert.ok(script.includes("st.lastOkAt=new Date(); st.lastError=null;"),
      name + " 成功路径未写 lastOkAt");
    assert.ok(script.includes("renderSrcHealth"), name + " 缺 renderSrcHealth");
    assert.ok(script.includes("SRC_STALE_MS"), name + " 缺新鲜度阈值表");
    assert.ok(script.includes("loadSrcHealth(d.srcHealth)"), name + " loadState 未读回源健康");
  }
  assert.ok(rendererHtml.includes('id="srcHealthList"'), "桌面缺源健康面板容器");
  assert.ok(webHtml.includes('id="srcHealthList"'), "网页缺源健康面板容器");
  assert.ok(!rendererHtml.includes('st.status="error"; st.updated=new Date()'), "桌面 HTML 内嵌脚本仍有失败重写 updated");
});

/* ================= N6: 网页版保留最低下载去掉线路速度兜底（只改网页版） ================= */

function loadWebDl() {
  const names = ["dlValueOf", "passesDlKeep", "rankDlHtml"];
  const pieces = names.map((n) => extractFunction(webScript, n));
  const sandbox = {
    pxSpeedOf: (ip) => (ip === "1.1.1.1" ? 50 : null),
    lineInfo: { down: 500, up: 100 },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("N6 网页版 dlValueOf：只认榜单逐 IP 速度，线路再快也不兜底", () => {
  const R = loadWebDl();
  assert.equal(R.dlValueOf({ ip: "1.1.1.1" }), 50); /* 榜单有值照常用 */
  assert.equal(R.dlValueOf({ ip: "2.2.2.2" }), null); /* 榜单无值、线路 500Mbps 也不兜底 */
  R.lineInfo = null;
  assert.equal(R.dlValueOf({ ip: "2.2.2.2" }), null);
});

test("N6 网页版 passesDlKeep：没测过下载的 IP 不再靠线路速度蒙混过关", () => {
  const R = loadWebDl();
  assert.equal(R.passesDlKeep({ ip: "2.2.2.2" }, 10), true); /* 无数据放行，不编造 */
  assert.equal(R.passesDlKeep({ ip: "1.1.1.1" }, 10), true); /* 榜单 50 ≥ 10 通过 */
  assert.equal(R.passesDlKeep({ ip: "1.1.1.1" }, 100), false); /* 榜单 50 < 100 筛掉 */
  assert.equal(R.passesDlKeep({ ip: "2.2.2.2" }, null), true);
});

test("N6 显示不动：排名行无逐 IP 数据时仍显示“线路速度”（rankDlHtml 自带分支）", () => {
  const R = loadWebDl();
  const html = R.rankDlHtml({ ip: "2.2.2.2" });
  assert.ok(html.includes("线路速度"), "排名行线路速度显示不应随 N6 消失");
  assert.ok(R.rankDlHtml({ ip: "1.1.1.1" }).includes("↓ 50 Mbps"));
});

test("N6 范围：只改网页版——桌面版 dlValueOf 保留线路兜底（桌面保留由 __yxKeepFilter 把关）", () => {
  const webFn = extractFunction(webScript, "dlValueOf");
  assert.ok(!webFn.includes("lineInfo"), "网页版 dlValueOf 仍含线路兜底");
  const deskFn = extractFunction(rendererScript, "dlValueOf");
  assert.ok(deskFn.includes("lineInfo.down"), "桌面版 dlValueOf 应保留原样（N6 只改网页版）");
  assert.ok(desktopJs.includes("pxSpeedOf(r.ip)"), "桌面版 __yxKeepFilter 应仍只认 r.dl → pxSpeedOf");
});

/* ================= N7: IPv6 行不再静默丢弃 ================= */

function loadPoolText() {
  const sandbox = {
    console,
    detectRegion: () => null,
    lineRegionHint: () => null,
    carrierTagOf: (v) => (String(v == null ? "" : v).indexOf("CMCC") >= 0 ? "CMCC" : null),
  };
  vm.createContext(sandbox);
  for (const n of ["isIPv4", "jsonPoolItems"]) {
    vm.runInContext(extractFunction(rendererScript, n), sandbox);
  }
  /* parsePoolText 含正则 {1,3}，naive 大括号计数的 extractFunction 提不出来，改用显式块锚点；
     1.3.11 起块首多了 normalizeIpV6 / parseHostPortToken / normalizeIpAny 等 helper，
     所以从块首注释起取整段 */
  const block = extractBlock(rendererScript,
    "/* 解析列表文本：纯 IP、IP:端口#地区、CIDR 段、中文名",
    "  return {entries:entries, cidrs:cidrs, invalid:invalid, invalidV6:invalidV6, netZero:netZero};\n}");
  vm.runInContext(block, sandbox);
  return sandbox;
}

test("N7→1.3.11 parsePoolText：合法 IPv6 进池（方括号 / 端口 / 标注），写坏的 v6 仍记 invalidV6", () => {
  const R = loadPoolText();
  const r = R.parsePoolText([
    "1.2.3.4#HK",
    "[2606:4700::1]:443#EDU-v6-HKG",
    "[2606:4700::2]#标注",
    "2606:4700::3#CMCC",
    "2606:4700::4",
    "12:30:45",
    "测速 100 Mbps",
    "[2400:cb00]#HK",
    "2606:4700::/32",
  ].join("\n"));
  const v6 = r.entries.filter((e) => e.ip.indexOf(":") >= 0);
  assert.equal(r.entries.length, 5); /* 1 个 v4 + 4 个 v6 */
  assert.equal(v6.length, 4);
  assert.equal(v6[0].ip, "2606:4700::1");
  assert.equal(v6[0].port, 443);
  assert.equal(v6[1].ip, "2606:4700::2");
  assert.equal(v6[1].port, null);
  assert.equal(v6[2].carrier, "CMCC"); /* 裸 IPv6#CMCC 也认分线 */
  /* 时间串 / 测速尾巴不算；[2400:cb00] 缺组、v6 CIDR 不支持展开 → 都记 invalidV6 */
  assert.equal(r.invalid, 2);
  assert.equal(r.invalidV6, 2);
});

test("N7→1.3.11 parsePoolText：JSON / JSONL 里的 IPv6 ip 也进池（规范化后去重）", () => {
  const R = loadPoolText();
  const r = R.parsePoolText(JSON.stringify([
    { ip: "2409:8c00::1", country: "HK" },
    { ip: "2409:8C00:0:0:0:0:0:1", country: "HK" },
    { ip: "1.2.3.4", country: "HK" },
  ]));
  assert.equal(r.entries.length, 2); /* 同一个地址的两种写法只算一条 */
  assert.equal(r.entries.filter((e) => e.ip === "2409:8c00::1").length, 1);
  assert.equal(r.invalid, 0);
  assert.equal(r.invalidV6, 0);
});

test("N7 提示链：mergeEntries 与 IPDB/优质库日志带 IPv6 行数（桌面 1.3.11 起改称「写法无法解析」）", () => {
  assert.ok(rendererScript.includes("function mergeEntries(key, label, entries, invalid, invalidV6, netZero)"),
    "桌面 mergeEntries 未接 invalidV6 参数");
  assert.ok(rendererScript.includes('其中 IPv6 行 "+invalidV6+" 个写法无法解析'),
    "桌面 mergeEntries 日志缺新的 IPv6 行数措辞");
  assert.ok(rendererScript.includes("totalInvalidV6"), "桌面缺 totalInvalidV6 累计");
  assert.ok(rendererScript.includes("invalidV6:parsed.invalidV6||0") || rendererScript.includes("invalidV6:invalidV6"),
    "桌面 fetchQualitySource 返回缺 invalidV6");
  /* 网页版 v33 起已同步 1.3.11 的 IPv6 解析：措辞与桌面一致，旧口径（暂不支持 IPv6 解析）必须消失 */
  assert.ok(webScript.includes('其中 IPv6 行 "+invalidV6+" 个写法无法解析'),
    "网页版 v33 应改称「写法无法解析」");
  assert.ok(!webScript.includes("暂不支持 IPv6 解析"), "网页版旧措辞应已删除");
});

/* ================= N8: “恢复默认设置”改 toast + 分按钮 ================= */

test("N8 静态：旧 resetDefaults 与旧 toast 已消失；桌面三按钮、网页一按钮", () => {
  for (const [name, html, script] of [["桌面", rendererHtml, rendererScript], ["网页", webHtml, webScript]]) {
    assert.ok(!/(?<![A-Za-z])resetDefaults\(/.test(script), name + " 仍有旧 resetDefaults 调用");
    assert.ok(script.includes("function resetBrowserDefaults(silent)"), name + " 缺 resetBrowserDefaults");
    assert.ok(!script.includes('toast("已恢复默认设置")'), name + " 旧 toast 文案仍在");
    assert.ok(html.includes('id="btnResetSettings"'), name + " 缺恢复浏览器默认按钮");
    assert.ok(html.includes("恢复浏览器默认"), name + " 按钮未改名");
  }
  assert.ok(rendererHtml.includes('id="btnResetDesktop"'), "桌面缺恢复桌面默认按钮");
  assert.ok(rendererHtml.includes('id="btnResetAll"'), "桌面缺全部恢复默认按钮");
  assert.ok(!webHtml.includes('id="btnResetDesktop"'), "网页不应有桌面按钮");
  assert.ok(rendererScript.includes("__yxDesktopSetLossCap(15)"), "桌面浏览器重置未把丢包上限写回 DS");
  assert.ok(rendererScript.includes("__yxDesktopSetMinDl(0)"), "桌面浏览器重置未把最低下载写回 DS");
  assert.ok(!webScript.includes("__yxDesktopSetLossCap"), "网页不应有 DS 桥接写回");
  assert.ok(rendererScript.includes("桌面专属配置未改动"), "桌面 toast 缺 DS 未改动说明");
  assert.ok(desktopJs.includes("__yxDesktopResetAll"), "desktop.js 缺 __yxDesktopResetAll");
});

function loadResetDesktop() {
  const calls = { resetAll: 0, browserSilent: [], toasts: [], confirms: 0 };
  const sandbox = {
    console,
    toast: (m) => calls.toasts.push(m),
    syncSettingsInputs: () => {},
    renderAll: () => {},
    saveState: () => {},
    resetBrowserDefaults: (silent) => calls.browserSilent.push(!!silent),
    confirm: (m) => { calls.confirms++; return true; },
    window: { __yxDesktopResetAll: () => calls.resetAll++ },
  };
  vm.createContext(sandbox);
  for (const n of ["resetDesktopDefaults", "resetAllDefaults"]) {
    vm.runInContext(extractFunction(rendererScript, n), sandbox);
  }
  return { sandbox, calls };
}

test("N8 resetDesktopDefaults：确认后调桥接、toast；取消则什么都不做", () => {
  const { sandbox, calls } = loadResetDesktop();
  sandbox.resetDesktopDefaults();
  assert.equal(calls.resetAll, 1);
  assert.equal(calls.confirms, 1);
  assert.ok(calls.toasts.includes("已恢复桌面默认设置"));
  sandbox.confirm = () => { calls.confirms++; return false; };
  sandbox.resetDesktopDefaults();
  assert.equal(calls.resetAll, 1); /* 取消后不再调用 */
  assert.equal(calls.confirms, 2);
});

test("N8 resetAllDefaults：确认后先清 DS 再静默清浏览器侧，只 toast 一次", () => {
  const { sandbox, calls } = loadResetDesktop();
  sandbox.resetAllDefaults();
  assert.equal(calls.resetAll, 1);
  assert.deepEqual(calls.browserSilent, [true]); /* 静默，避免双 toast */
  assert.deepEqual(calls.toasts, ["已恢复全部默认设置（浏览器 + 桌面）"]);
});

test("N8 桥接不可用时：只提示，不 confirm、不动配置", () => {
  const { sandbox, calls } = loadResetDesktop();
  sandbox.window = {};
  sandbox.resetDesktopDefaults();
  assert.equal(calls.confirms, 0);
  assert.equal(calls.resetAll, 0);
  assert.ok(calls.toasts.includes("桌面桥接不可用，无法恢复桌面默认"));
});

test("N8 __yxDesktopResetAll：整份 DS 回到 DS_DEFAULTS，proxyBaseline 是新对象", () => {
  const defaults = { lossCap: 15, minDl: 0, cfToken: "", telegramBotToken: "",
    proxyBaseline: { ips: [], knownProxyIps: [] } };
  const calls = { save: 0, sync: 0 };
  const sandbox = {
    console,
    DS: { lossCap: 25, minDl: 10, cfToken: "secret",
      telegramBotToken: "bot-secret",
      proxyBaseline: { ips: ["1.2.3.4"], knownProxyIps: ["5.6.7.8"] } },
    DS_DEFAULTS: defaults,
    saveDS: () => calls.save++,
    syncDesktopInputs: () => calls.sync++,
    window: {},
  };
  vm.createContext(sandbox);
  const block = extractBlock(fs.readFileSync(DESKTOP_PATH, "utf8"),
    "window.__yxDesktopResetAll = function () {",
    "    syncDesktopInputs();\n  };");
  vm.runInContext(block, sandbox);
  sandbox.window.__yxDesktopResetAll();
  assert.equal(sandbox.DS.lossCap, 15);
  assert.equal(sandbox.DS.minDl, 0);
  assert.equal(sandbox.DS.cfToken, "");
  assert.equal(sandbox.DS.telegramBotToken, "");
  assert.deepEqual([...sandbox.DS.proxyBaseline.ips], []);
  assert.deepEqual([...sandbox.DS.proxyBaseline.knownProxyIps], []);
  assert.notEqual(sandbox.DS.proxyBaseline, defaults.proxyBaseline); /* 不是共享引用 */
  assert.equal(calls.save, 1);
  assert.equal(calls.sync, 1);
});

/* ================= N9: 历史 run diff + 历史时间范围切换 ================= */

function loadHistDiff() {
  const sandbox = {
    console,
    /* lossPct 按真实语义 stub：att+fail>0 时 fail 占比（%），否则 null */
    lossPct: (r) => {
      const a = (r.att || 0) + (r.fail || 0);
      return a > 0 ? Math.round((r.fail || 0) / a * 100) : null;
    },
    runs: [],
    histRangeVal: "all",
    histDiffAId: null,
    histDiffBId: null,
    histDiffShown: false,
  };
  vm.createContext(sandbox);
  for (const n of ["latestRun", "filterRunsByRange", "diffRuns"]) {
    vm.runInContext(extractFunction(rendererScript, n), sandbox);
  }
  return sandbox;
}

const mkRun = (id, atISO, snap, snapTotal) => ({
  id, at: atISO, total: snap.length, alive: snap.length, fc: 20, top: 0,
  snapshot: snap, snapTotal: (snapTotal == null ? snap.length : snapTotal),
});
const row = (ip, avg, att, fail) => ({ ip, region: "HK", ok: true, avg, att, fail });

test("N9 latestRun：“本次结果”= at 最大的那轮（不依赖数组顺序）", () => {
  const R = loadHistDiff();
  const now = Date.now();
  const iso = (msAgo) => new Date(now - msAgo).toISOString();
  const list = [
    mkRun(1, iso(86400000), [], 0),
    mkRun(2, iso(0), [], 0),
    mkRun(3, iso(3600000), [], 0),
  ];
  assert.equal(R.latestRun(list).id, 2);
  assert.equal(R.latestRun([]), null);
  assert.equal(R.latestRun([{ id: 9, at: "not-a-date" }]), null);
});

test("N9 filterRunsByRange：本次/近1/7/15/30天/全部", () => {
  const R = loadHistDiff();
  const now = Date.now();
  const H = 3600000;
  const iso = (hAgo) => new Date(now - hAgo * H).toISOString();
  const list = [mkRun(1, iso(0), [], 0), mkRun(2, iso(48), [], 0), mkRun(3, iso(8 * 24), [], 0),
    mkRun(4, iso(16 * 24), [], 0), mkRun(5, iso(31 * 24), [], 0)];
  const ids = (rs) => [...rs.map((r) => r.id)]; /* vm 沙箱数组跨 realm，展开重建再比较 */
  assert.deepEqual(ids(R.filterRunsByRange(list, "latest", now)), [1]);
  assert.deepEqual(ids(R.filterRunsByRange(list, "d1", now)), [1]);
  assert.deepEqual(ids(R.filterRunsByRange(list, "d7", now)), [1, 2]);
  assert.deepEqual(ids(R.filterRunsByRange(list, "d15", now)), [1, 2, 3]);
  assert.deepEqual(ids(R.filterRunsByRange(list, "d30", now)), [1, 2, 3, 4]);
  assert.deepEqual(ids(R.filterRunsByRange(list, "all", now)), [1, 2, 3, 4, 5]);
});

test("N9 diffRuns：新增/消失/保留的 avg·排名·丢包变化，变好/变坏可双计", () => {
  const R = loadHistDiff();
  const A = mkRun(1, "2026-12-04T10:00:00.000Z", [
    row("1.1.1.1", 100, 10, 0), row("2.2.2.2", 200, 10, 1), row("3.3.3.3", 300, 10, 0),
  ]);
  const B = mkRun(2, "2026-12-04T12:00:00.000Z", [
    row("1.1.1.1", 80, 10, 0), row("2.2.2.2", 250, 10, 0), row("4.4.4.4", 150, 10, 0),
  ]);
  const d = R.diffRuns(A, B);
  assert.deepEqual([...d.added.map((x) => x.ip)], ["4.4.4.4"]);
  assert.deepEqual([...d.gone.map((x) => x.ip)], ["3.3.3.3"]);
  assert.equal(d.kept.length, 2);
  const k1 = d.kept.find((k) => k.ip === "1.1.1.1");
  assert.equal(k1.dAvg, -20); /* 100 → 80，变好 */
  assert.equal(k1.rankDelta, 0);
  const k2 = d.kept.find((k) => k.ip === "2.2.2.2");
  assert.equal(k2.dAvg, 50); /* 200 → 250，变坏 */
  assert.equal(k2.dLoss, -9); /* 丢包 9% → 0%，变好：同一 IP 两边都计 */
  assert.equal(d.better, 2);
  assert.equal(d.worse, 1);
  assert.equal(d.addedUncertain, false);
  assert.equal(d.goneUncertain, false);
});

test("N9 diffRuns：快照被截断时新增/消失标低置信度（snapTotal 作根治）", () => {
  const R = loadHistDiff();
  const A = mkRun(1, "2026-12-04T10:00:00.000Z", [row("1.1.1.1", 100, 10, 0)], 500); /* A 轮共 500 条只存 1 条 */
  const B = mkRun(2, "2026-12-04T12:00:00.000Z", [row("2.2.2.2", 100, 10, 0)], 1);
  const d = R.diffRuns(A, B);
  assert.equal(d.addedUncertain, true); /* 新增可能是 A 轮截断造成的 */
  assert.equal(d.goneUncertain, false);
  const d2 = R.diffRuns(B, A);
  assert.equal(d2.goneUncertain, true); /* 反过来：B 作 A 轮时消失低置信度 */
  assert.equal(d2.addedUncertain, false);
  const C = mkRun(3, "2026-12-04T12:00:00.000Z", [row("2.2.2.2", 100, 10, 0)], 1);
  const d3 = R.diffRuns(B, C); /* 都不截断：快照外无 IP，不确定=false */
  assert.equal(d3.addedUncertain, false);
  assert.equal(d3.goneUncertain, false);
});

test("N9 静态：snapTotal 进持久化与新建轮次；控件与接线两端一致；diff 不持久化", () => {
  for (const [name, html, script] of [["桌面", rendererHtml, rendererScript], ["网页", webHtml, webScript]]) {
    assert.ok(script.includes("snapTotal:"), name + " 缺 snapTotal");
    assert.ok(script.includes("snapTotal:snapWithDl.length"), name + " 新建轮次未记 snapTotal");
    assert.ok(html.includes('id="histRange"'), name + " 缺时间范围选择器");
    assert.ok(html.includes('id="histDiffA"') && html.includes('id="histDiffB"'), name + " 缺对比轮次选择器");
    assert.ok(html.includes('id="btnHistDiff"'), name + " 缺对比按钮");
    assert.ok(script.includes("function diffRuns(a, b)"), name + " 缺 diffRuns");
    assert.ok(script.includes("function filterRunsByRange"), name + " 缺 filterRunsByRange");
    assert.ok(script.includes("本次结果"), name + " 缺“本次结果”选项");
    assert.ok(script.includes("低置信度"), name + " 缺低置信度标注");
    assert.ok(script.includes("fillHistDiffSelects()"), name + " renderHistory 未刷新对比选择器");
  }
  /* diff/筛选是只读视图状态，不进 collectState 的持久化对象 */
  const cs = extractBlock(rendererScript, "function collectState(){", "function writeState(){");
  assert.ok(!cs.includes("histDiff"), "collectState 不应持久化 diff 状态");
  assert.ok(!cs.includes("histRange"), "collectState 不应持久化筛选状态");
});

/* ================= 版本：桌面版 1.3.13 · 基于网页版 v34 ================= */

test("版本：徽标、网页标题、package.json/lock 一致；根副本与渲染器一致", () => {
  assert.ok(rendererHtml.includes("桌面版 v1.3.15 · 基于网页版 v36"));
  assert.ok(fs.readFileSync(ROOT_HTML_PATH, "utf8").includes("桌面版 v1.3.15 · 基于网页版 v36"));
  assert.ok(webHtml.includes("<title>在线优选静态版 v36</title>"));
  assert.ok(webHtml.includes(">v36</span>"));
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  assert.equal(pkg.version, "1.3.15");
  assert.ok(pkg.scripts.test.includes("test/v135-n1-n9.test.js"), "test 脚本未补 v135 测试文件");
  assert.ok(pkg.build.files.includes("proxycheck.js"), "build.files 缺 proxycheck.js（1.3.4 的教训）");
  assert.ok(pkg.build.files.includes("renderer/**/*"), "build.files 缺 renderer");
});
