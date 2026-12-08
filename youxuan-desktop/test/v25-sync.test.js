/**
 * test/v25-sync.test.js — 网页版 v25 同步进桌面版 1.2.0 的定向测试（node:test）
 *
 * 被测函数全部从交付文件 renderer/index.html 里原样抽出（按函数名 + 花括号
 * 配对截取，不测重写副本）；DOM 用桩（$ 返回 null，window 上只挂桥接桩）。
 * 覆盖 v25 的 8 项改动 + v24 补齐的地区白名单桥接。
 * 涉及公网的数字一律不在这里断言；只测逻辑。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const HTML_PATH = path.join(__dirname, "..", "renderer", "index.html");
const UPDATES_PATH = path.join(__dirname, "..", "updates.json");

function extractFunction(src, name) {
  const re = new RegExp("function " + name + "\\s*\\(");
  const m = re.exec(src);
  assert.ok(m, "function " + name + " not found in renderer");
  let i = src.indexOf("{", m.index);
  assert.ok(i >= 0, "no body for " + name);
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

/* 从交付文件原样抽出被测函数 + 依赖，在沙箱里求值 */
function loadRenderer() {
  const html = fs.readFileSync(HTML_PATH, "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const names = [
    "median", "groupKey", "groupSort", "regionName",
    "jitterOf", "jitterSortVal", "scoreOf",
    "lossOf", "lossPct", "dlValueOf", "pxSpeedOf",
    "passesLossCap", "passesDlKeep", "lossCapVal", "minDlKeepVal",
    "parseRegionList", "parseRegionListLoose", "regionAllowed",
    "__yxDesktopKeepSettings", "syncDesktopRegionLists",
    "sortAlive", "computeGroups", "capFinalists",
    "deadInSnapshot", "skipBadHistory", "top20Key", "pruneRuns",
    // v28：评分权重/分项/端口过滤/IPv6 目标（scoreOf 改走 scoreParts）
    "clampWeight", "scoreWeights", "scoreParts", "scorePartsText",
    "portFilterVal", "setScoreWeights", "setPortFilter", "isIPv6", "dnsTargetsFor",
  ];
  const pieces = names.map((n) => extractFunction(script, n));
  // var 声明（不是函数，单独抽）：评分默认权重 + 纯浏览器回退的权重/端口过滤
  const varDecls = ["SCORE_W_DEFAULT", "webWeights", "webPortFilter"].map((n) => {
    const m = script.match(new RegExp("var " + n + "=[^;]*;"));
    assert.ok(m, "var " + n + " not found in renderer");
    return m[0];
  });
  // regionAllow / regionBlock 全局量（computeGroups 依赖）
  const regionDecl = script.match(/var regionAllow = \[\], regionBlock = \[\];/);
  assert.ok(regionDecl, "regionAllow/regionBlock declaration not found");
  const sandbox = {
    window: {},
    $: () => null, // 桌面版渲染器里没有 lossCapSel / minDlKeep 这两个 DOM 输入
    REGIONS: [{ code: "HK" }, { code: "JP" }, { code: "US" }],
    REGION_NAMES: { HK: "香港", JP: "日本", US: "美国" },
    pxBoard: null,
    HISTORY_DAYS: 30, HISTORY_MAX: 100,
    pxSpeedCache: { board: null, map: {} },
    lineInfo: null,
    runs: [],
    console,
  };
  sandbox.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(varDecls.join("\n") + "\n" + regionDecl[0] + "\n" + pieces.join("\n"), sandbox);
  return sandbox;
}

const R = loadRenderer();

function setBridge(keep) {
  // keep: {lossCap, minDl, allow, block} | null（null = 没有桥接）
  R.window.__yxDesktopKeep = keep ? () => keep : undefined;
  R.window.__yxKeepFilter = undefined;
}

/* vm 沙箱里的数组与宿主数组原型不同：deepStrictEqual 跨 realm 会误判，转宿主数组再比 */
function hostArr(a) { return Array.from(a); }

function rAvg(ip, avg, extra) {
  return Object.assign({ ip, region: "HK", ok: true, avg, samples: avg == null ? [] : [avg], att: 3, fail: 0 }, extra || {});
}

/* ---------- jitterOf / jitterSortVal ---------- */

test("v25 jitterOf: 样本不足返回 null，不编造；过滤非有限数", () => {
  assert.equal(R.jitterOf({ samples: [] }), null);
  assert.equal(R.jitterOf({ samples: [100] }), null);
  assert.equal(R.jitterOf({}), null);
  assert.equal(R.jitterOf({ samples: [100, 120] }), 20);
  assert.equal(R.jitterOf({ samples: [100, null, 130, NaN] }), 30); // 只剩 100/130 两个有限数
  assert.equal(R.jitterOf({ samples: [null, NaN] }), null);
});

test("v25 jitterSortVal: null 排最后（1e9）", () => {
  assert.equal(R.jitterSortVal({ samples: [100] }), 1e9);
  assert.equal(R.jitterSortVal({ samples: [100, 130] }), 30);
});

/* ---------- scoreOf ---------- */

test("v25 scoreOf: 延迟 + 抖动*0.5 + 丢包*8 - 下载加分（封顶 80）", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  // avg 100，抖动 20，丢包 1/3≈33%，无下载：100 + 10 + 33*8 = 374
  const r = rAvg("1.1.1.1", 100, { samples: [90, 110], att: 3, fail: 1 });
  assert.equal(R.scoreOf(r), 100 + 10 + 33 * 8);
  // 下载 50Mbps：加分 min(80, 100)=80
  const r2 = rAvg("1.1.1.2", 100, { samples: [90, 110], att: 3, fail: 1, dl: 50 });
  assert.equal(R.scoreOf(r2), 100 + 10 + 33 * 8 - 80);
  // 下载 100Mbps：加分仍封顶 80，不多扣
  const r3 = rAvg("1.1.1.3", 100, { samples: [90, 110], att: 3, fail: 1, dl: 100 });
  assert.equal(R.scoreOf(r3), 100 + 10 + 33 * 8 - 80);
  // 下载负值 / 无数据：不加分也不反向加分
  const r4 = rAvg("1.1.1.4", 100, { samples: [90, 110], att: 3, fail: 1, dl: -5 });
  assert.equal(R.scoreOf(r4), 100 + 10 + 33 * 8);
  // 样本不足：抖动按 0 计
  const r5 = rAvg("1.1.1.5", 100, { samples: [100], att: 3, fail: 0 });
  assert.equal(R.scoreOf(r5), 100);
  // avg null：最大分，排最后
  assert.equal(R.scoreOf({ avg: null, samples: [] }), Number.MAX_SAFE_INTEGER);
});

test("v25 scoreOf（桌面版改动）: 下载速度优先取原生实测 r.dl", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  // 同一 IP：榜单速度不存在时 r.dl=30 仍给 60 分加分；r.dl 优先于榜单
  const r = rAvg("2.2.2.2", 100, { samples: [100, 100], att: 3, fail: 0, dl: 30 });
  assert.equal(R.scoreOf(r), 100 - 60);
});

test("v25 scoreOf（桌面版改动）: 不吃线路速度兜底——没逐 IP 下载数据的 IP 不加分", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  R.lineInfo = { down: 100 }; // 线路测速 100Mbps：dlValueOf 会返回它，但 scoreOf 不能认
  const r = rAvg("2.2.2.3", 100, { samples: [100, 100], att: 3, fail: 0 });
  assert.equal(R.scoreOf(r), 100); // 无 r.dl、无榜单速度 → 加分 0
  assert.equal(R.dlValueOf(r), 100); // 对照：dlValueOf 本身仍走线路兜底（别处沿用旧行为）
  R.lineInfo = null;
});

/* ---------- passesLossCap / passesDlKeep / 取值 ---------- */

test("v25 passesLossCap: cap=0 不过滤；无丢包记录放行", () => {
  assert.equal(R.passesLossCap(rAvg("1.1.1.1", 100), 0), true);
  assert.equal(R.passesLossCap(rAvg("1.1.1.1", 100, { att: 3, fail: 1 }), 15), false); // 33% > 15%
  assert.equal(R.passesLossCap(rAvg("1.1.1.1", 100, { att: 3, fail: 1 }), 50), true);
  assert.equal(R.passesLossCap({ att: 0, fail: 0 }, 15), true); // lossPct null
});

test("v25 passesDlKeep: minDl 为空不过滤；无速度数据放行（网页版规则）", () => {
  assert.equal(R.passesDlKeep(rAvg("1.1.1.1", 100), null), true);
  assert.equal(R.passesDlKeep(rAvg("1.1.1.1", 100), 0), true);
  assert.equal(R.passesDlKeep(rAvg("1.1.1.1", 100), 10), true); // 无 dl 数据放行
  assert.equal(R.passesDlKeep(rAvg("1.1.1.1", 100, { dl: 5 }), 10), false);
  assert.equal(R.passesDlKeep(rAvg("1.1.1.1", 100, { dl: 20 }), 10), true);
});

test("v25 lossCapVal/minDlKeepVal: 有桥接走桌面版设置，没有走默认值", () => {
  setBridge({ lossCap: 25, minDl: 10, allow: "", block: "" });
  assert.equal(R.lossCapVal(), 25);
  assert.equal(R.minDlKeepVal(), 10);
  setBridge({ lossCap: 0, minDl: 0, allow: "", block: "" });
  assert.equal(R.lossCapVal(), 0);
  assert.equal(R.minDlKeepVal(), null);
  setBridge(null);
  assert.equal(R.lossCapVal(), 15); // $ 桩返回 null，无 DOM 输入
  assert.equal(R.minDlKeepVal(), null);
});

/* ---------- 地区黑白名单 ---------- */

test("v25 regionAllowed: 黑名单优先；白名单非空才限流；UNKNOWN 只受黑名单管", () => {
  assert.equal(R.regionAllowed("HK", [], []), true);
  assert.equal(R.regionAllowed("HK", [], ["HK"]), false);
  assert.equal(R.regionAllowed("HK", ["JP"], []), false);
  assert.equal(R.regionAllowed("JP", ["JP"], ["HK"]), true);
  assert.equal(R.regionAllowed("HK", ["HK"], ["HK"]), false); // 黑名单优先于白名单
  assert.equal(R.regionAllowed("UNKNOWN", ["HK"], []), true); // UNKNOWN 不受白名单限制
  assert.equal(R.regionAllowed("UNKNOWN", [], ["UNKNOWN"]), false);
});

test("v25 parseRegionList: 只认 8 个码，去重、大写", () => {
  assert.deepEqual(hostArr(R.parseRegionList("hk, JP,xx,HK")), ["HK", "JP"]);
  assert.deepEqual(hostArr(R.parseRegionList("")), []);
});

test("v25 parseRegionListLoose（桌面版）: 不限 8 个码，任意地区码可用", () => {
  assert.deepEqual(hostArr(R.parseRegionListLoose("de, US,,de")), ["DE", "US"]);
});

/* ---------- computeGroups ---------- */

test("v25 computeGroups: 丢包/下载筛掉数只对已启用地区计数", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  const bad = rAvg("1.1.1.1", 100, { att: 3, fail: 3 }); // 100% 丢包
  const good = rAvg("1.1.1.2", 120, { att: 3, fail: 0 });
  const usBad = rAvg("1.1.1.3", 100, { region: "US", att: 3, fail: 3 });
  const groups = R.computeGroups([bad, good, usBad], new Set(["HK"]), 20, 0, "quality");
  const hk = groups.find((g) => g.key === "HK");
  const us = groups.find((g) => g.key === "US");
  assert.equal(hk.included, true);
  assert.equal(hk.lossDropped, 1); // 已启用组计 1
  assert.equal(hk.kept.length, 1);
  assert.equal(hk.kept[0].ip, "1.1.1.2");
  assert.equal(us.included, false);
  assert.equal(us.lossDropped, 0); // 未启用组记 0（v25 修的 bug）
  assert.equal(us.dlDropped, 0);
  assert.equal(us.kept.length, 0);
});

test("v25 computeGroups: 桌面版保留过滤（__yxKeepFilter）筛掉的数单独记 keepDropped", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  R.window.__yxKeepFilter = function (r) { return r.ip !== "1.1.1.2"; };
  const a = rAvg("1.1.1.1", 100, { att: 3, fail: 0 });
  const b = rAvg("1.1.1.2", 120, { att: 3, fail: 0 });
  const groups = R.computeGroups([a, b], new Set(["HK"]), 20, 0, "quality");
  assert.equal(groups[0].kept.length, 1);
  assert.equal(groups[0].kept[0].ip, "1.1.1.1");
  assert.equal(groups[0].keepDropped, 1);
  assert.equal(groups[0].lossDropped, 0); // 两道过滤的计数不混
  R.window.__yxKeepFilter = undefined;
});
test("v25 computeGroups: 先过滤再取前 keep，超标的后面能补位", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  const bad = rAvg("1.1.1.1", 100, { att: 3, fail: 3 });
  const good1 = rAvg("1.1.1.2", 120, { att: 3, fail: 0 });
  const good2 = rAvg("1.1.1.3", 130, { att: 3, fail: 0 });
  const groups = R.computeGroups([bad, good1, good2], new Set(["HK"]), 1, 0, "quality");
  assert.equal(groups[0].kept.length, 1);
  assert.equal(groups[0].kept[0].ip, "1.1.1.2"); // 排第一的坏 IP 被筛掉后由好 IP 补位
});

test("v25 computeGroups: 黑白名单决定 included，桌面版桥接生效", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "HK", block: "US" });
  const hk = rAvg("1.1.1.1", 100);
  const us = rAvg("1.1.1.2", 100, { region: "US" });
  const groups = R.computeGroups([hk, us], new Set(["HK", "US"]), 20, 0, "quality");
  assert.equal(groups.find((g) => g.key === "HK").included, true);
  assert.equal(groups.find((g) => g.key === "US").included, false);
  assert.equal(groups.find((g) => g.key === "US").lossDropped, 0);
});

/* ---------- sortAlive / capFinalists ---------- */

test("v25 sortAlive: 综合分平局按 IP 决胜，顺序与输入无关", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  const a = rAvg("1.1.1.2", 100, { samples: [100, 100], att: 3, fail: 0 });
  const b = rAvg("1.1.1.1", 100, { samples: [100, 100], att: 3, fail: 0 });
  assert.deepEqual(R.sortAlive([a, b], "quality").map((r) => r.ip), ["1.1.1.1", "1.1.1.2"]);
  assert.deepEqual(R.sortAlive([b, a], "quality").map((r) => r.ip), ["1.1.1.1", "1.1.1.2"]);
});

test("v25 sortAlive stable: 抖动未知（null）排最后", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  const noJit = rAvg("1.1.1.1", 50, { samples: [50] });
  const jit = rAvg("1.1.1.2", 200, { samples: [190, 210] });
  assert.deepEqual(R.sortAlive([noJit, jit], "stable").map((r) => r.ip), ["1.1.1.2", "1.1.1.1"]);
});

test("v25 capFinalists: 封顶时每地区保底 + 末尾按延迟、平局按 IP", () => {
  const list = [];
  for (let i = 1; i <= 12; i++) list.push(rAvg("10.0.0." + i, 100 + i));
  const out = R.capFinalists(list, 5, 10);
  assert.equal(out.length, 5);
  assert.deepEqual(hostArr(out.map((r) => r.ip)), ["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4", "10.0.0.5"]);
  // 平局：同延迟按 IP 排
  const tie = [rAvg("1.1.1.2", 100), rAvg("1.1.1.1", 100), rAvg("1.1.1.3", 100)];
  assert.deepEqual(hostArr(R.capFinalists(tie, 2, 10).map((r) => r.ip)), ["1.1.1.1", "1.1.1.2"]);
});

/* ---------- skipBadHistory / deadInSnapshot / top20Key ---------- */

test("v25 deadInSnapshot: 只有 att>=3 且全失败才算死", () => {
  const snap = [
    { ip: "1.1.1.1", att: 3, fail: 3 },
    { ip: "1.1.1.2", att: 2, fail: 2 },
    { ip: "1.1.1.3", att: 3, fail: 2 },
  ];
  assert.equal(R.deadInSnapshot(snap, "1.1.1.1"), true);
  assert.equal(R.deadInSnapshot(snap, "1.1.1.2"), false); // att<3
  assert.equal(R.deadInSnapshot(snap, "1.1.1.3"), false); // 没全死
  assert.equal(R.deadInSnapshot(snap, "9.9.9.9"), false);
  assert.equal(R.deadInSnapshot(null, "1.1.1.1"), false);
});

test("v25 skipBadHistory: 一轮历史一轮即跳；两轮历史要连续两轮都死；全跳过时不跳", () => {
  const dead = { ip: "1.1.1.1", att: 3, fail: 3 };
  const live = { ip: "1.1.1.2", att: 3, fail: 0 };
  const entries = [{ ip: "1.1.1.1" }, { ip: "1.1.1.2" }];
  R.runs = [{ snapshot: [dead, live] }];
  let res = R.skipBadHistory(entries);
  assert.deepEqual(hostArr(res.skipped.map((e) => e.ip)), ["1.1.1.1"]);
  R.runs = [{ snapshot: [dead, live] }, { snapshot: [dead, live] }];
  res = R.skipBadHistory(entries);
  assert.deepEqual(hostArr(res.skipped.map((e) => e.ip)), ["1.1.1.1"]);
  R.runs = [{ snapshot: [dead, live] }, { snapshot: [live] }]; // 上一轮活着
  res = R.skipBadHistory(entries);
  assert.deepEqual(hostArr(res.skipped), []);
  R.runs = [];
  res = R.skipBadHistory(entries);
  assert.deepEqual(hostArr(res.skipped), []);
  R.runs = [{ snapshot: [dead] }]; // 候选全是死的：不跳过
  res = R.skipBadHistory([{ ip: "1.1.1.1" }]);
  assert.deepEqual(hostArr(res.kept.map((e) => e.ip)), ["1.1.1.1"]);
  assert.deepEqual(hostArr(res.skipped), []);
  R.runs = [];
});

test("v25 top20Key: 按综合分取前 20 的 IP 顺序", () => {
  setBridge({ lossCap: 15, minDl: null, allow: "", block: "" });
  const list = [rAvg("1.1.1.3", 300), rAvg("1.1.1.1", 100), rAvg("1.1.1.2", 200)];
  assert.equal(R.top20Key(list), "1.1.1.1,1.1.1.2,1.1.1.3");
});

/* ---------- pruneRuns ---------- */

test("v25 pruneRuns: 只留最近 30 天、最多 100 条", () => {
  const now = Date.now();
  const old = { at: new Date(now - 31 * 86400000).toISOString() };
  const fresh = { at: new Date(now - 1000).toISOString() };
  assert.deepEqual(hostArr(R.pruneRuns([old, fresh])), [fresh]);
  const many = Array.from({ length: 150 }, () => fresh);
  assert.equal(R.pruneRuns(many).length, 100);
});

/* ---------- updates.json 草稿（1.2.0） ---------- */

/* updates.json 由发布流程改（不要手改版本号）：这里只断言不变量，不锁死具体版本——
   1.3.4 发布时只改了 updates.json 没改本测试，导致 1.3.4 全绿前有 1 个假失败。 */
test("updates.json 草稿: Windows 条目版本合法、下载链接与版本号自洽，SHA256 为 64 位十六进制", () => {
  const d = JSON.parse(fs.readFileSync(UPDATES_PATH, "utf8"));
  assert.equal(d.app, "youxuan-desktop");
  const v = d.windows.version;
  assert.match(v, /^\d+\.\d+\.\d+$/, "windows.version 应为合法 semver");
  assert.equal(d.windows.minVersion, "1.1.0");
  assert.match(d.windows.sha256, /^[0-9a-f]{64}$/);
  /* 2026-12-05 起：清单在 GitHub Pages，安装包在 GitHub Releases；资产名必须与
     ci/workflow-ci-and-build.yml 的 release job 上传的名字逐字一致
     （youxuan-desktop-{版本}-portable.exe / youxuan-android-{版本}-debug.apk），
     否则 /releases/latest/download/<资产名> 会 404。 */
  assert.ok(d.windows.downloadUrl.startsWith("https://github.com/xiaofeichangwan/hymhidns/releases/latest/download/"),
    "windows 下载地址应指向 GitHub Releases 的 latest/download");
  assert.ok(d.windows.downloadUrl.endsWith("youxuan-desktop-" + v + "-portable.exe"), "下载文件名应与版本号一致");
  assert.ok(!/r2\.dev/.test(d.windows.downloadUrl), "不该再指向 CF R2（pub-*.r2.dev）");
  /* 安卓版本：1.3.12 起 android-app/package.json 升到 1.3.0（未发版），清单仍留已发版的 1.2.0，
     不锁死具体版本：只断言「清单版本不超前于应用版本」（发版纪律，1.3.6 起） */
  const androidPkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "android-app", "package.json"), "utf8"));
  const cmpv = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  assert.ok(cmpv(d.android.version, androidPkg.version) <= 0, "清单 android.version 不能超前于 android-app/package.json");
  assert.ok(d.android.downloadUrl.startsWith("https://github.com/xiaofeichangwan/hymhidns/releases/latest/download/"));
  assert.ok(d.android.downloadUrl.match(new RegExp("youxuan-android-" + d.android.version.replace(/\./g,"\\.") + "-(?:release|debug)\\.apk$")));
  assert.match(d.android.sha256, /^[0-9a-f]{64}$/);
});
