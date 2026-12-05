/**
 * test/v138-hunt.test.js — 1.3.8：狩猎记录表补「抖动 / 命中次数」、CTGNet 纠偏、
 * 更新器走 electron.net、收尾项（node:test）
 *
 * 聚合算法全部直接从 tracehunt.js require 来测；接线部分读交付文件做静态断言。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const HUNT = require("../tracehunt");
const nr = require("../netroute");

const RENDERER = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML = path.join(ROOT, "index.html");
const DESKTOP_JS = path.join(ROOT, "desktop.js");
const RENDERER_JS = path.join(ROOT, "renderer", "desktop.js");
const HUNT_JS = path.join(ROOT, "tracehunt.js");
const HUNT_RENDERER_JS = path.join(ROOT, "renderer", "tracehunt.js");
const UPDATER = path.join(ROOT, "updater.js");
const PKG = path.join(ROOT, "package.json");
const UPDATES = path.join(ROOT, "updates.json");

/* ---------- 样本 ---------- */

function mkSample(o) {
  return Object.assign({
    ip: "162.159.128.34",
    line: "联通家宽",
    period: "晚高峰",
    at: "2026-12-05T20:00:00.000Z",
    session: 1,
    hit: true,
    lastMs: 205.4,
    confidence: "high（连续≥2跳）",
    hops: 5,
    exitHop: "3",
    premium: "59.43.*前缀(CN2)@3",
    note: "",
  }, o || {});
}

const SAMPLE_RESULT = {
  ok: true,
  target: "162.159.128.34",
  hops: [
    { idx: 1, ip: "192.168.1.1", ms: 1, private: true },
    { idx: 2, ip: "219.158.1.1", ms: 5, carrier: "cu", tier: "backbone", label: "169" },
    { idx: 3, ip: "59.43.16.166", ms: 30, carrier: "ct", tier: "premium", label: "CN2" },
    { idx: 4, ip: "59.43.182.73", ms: 31, carrier: "ct", tier: "premium", label: "CN2" },
    { idx: 5, ip: "162.159.128.34", ms: 205.4, carrier: null, tier: "cdn", label: "Cloudflare" },
  ],
  ruleC: {
    hit: true,
    confidence: "high",
    exitHop: 3,
    premiumHops: [
      { idx: 3, ip: "59.43.16.166", label: "CN2", carrier: "ct", asn: null },
      { idx: 4, ip: "59.43.182.73", label: "CN2", carrier: "ct", asn: null },
    ],
    consecutive: 2,
    unknownHops: 0,
    publicHops: 4,
    unknownRatio: 0,
    reasons: [],
  },
  lookupSkipped: 0,
  degraded: null,
};

/* ================= ① 抖动公式 ================= */

test("抖动：样本标准差（分母 n−1），保留 1 位小数；n<2 显示「—」", () => {
  /* [205.4, 210.4]：均值 207.9，偏差 ±2.5，sqrt(12.5/1)=3.5355… → 3.5 */
  const sd = HUNT.sampleStdDev([205.4, 210.4]);
  assert.ok(Math.abs(sd - 3.5355339) < 1e-6, "公式应为样本标准差");
  assert.equal(HUNT.jitterText([205.4, 210.4]), "3.5");
  assert.equal(HUNT.jitterText([100, 100]), "0.0");
  assert.equal(HUNT.jitterText([100]), "—", "单样本无定义");
  assert.equal(HUNT.jitterText([]), "—");
  /* 总体标准差（分母 n）是 2.5，必须区分开 */
  assert.notEqual(HUNT.jitterText([205.4, 210.4]), "2.5");
  /* 非数字/NaN 被过滤；过滤后不足 2 个仍是「—」 */
  assert.equal(HUNT.jitterText([100, NaN, null, "200"]), "—");
  assert.equal(HUNT.sampleStdDev([1, 2, 3, 4]), Math.sqrt(5 / 3));
});

/* ================= ② 样本提取 / 持久化 ================= */

test("sampleFromResult：命中、终点延迟、线路/时段/会话都进样本；失败也记样本（延迟为空）", () => {
  const s = HUNT.sampleFromResult("162.159.128.34", SAMPLE_RESULT, { line: "联通家宽", period: "深夜", session: 7 }, new Date("2026-12-05T23:10:00.000Z"));
  assert.equal(s.ip, "162.159.128.34");
  assert.equal(s.line, "联通家宽");
  assert.equal(s.period, "深夜");
  assert.equal(s.session, 7);
  assert.equal(s.at, "2026-12-05T23:10:00.000Z");
  assert.equal(s.hit, true);
  assert.equal(s.lastMs, 205.4);
  assert.match(s.confidence, /^high/);
  assert.equal(s.hops, 5);

  const bad = HUNT.sampleFromResult("1.1.1.1", { ok: false, error: "trace-failed" }, { line: "电信公司", period: "晚高峰" });
  assert.equal(bad.hit, false);
  assert.equal(bad.lastMs, null);
  assert.equal(bad.confidence, "追踪失败");
  assert.match(bad.note, /trace-failed/);
});

test("appendSample / normalizeSamples：上限丢最旧、坏条目清洗掉", () => {
  let list = [];
  for (let i = 1; i <= 5; i++) list = HUNT.appendSample(list, mkSample({ ip: "10.0.0." + i, lastMs: i }), 3);
  assert.deepEqual(list.map((s) => s.ip), ["10.0.0.3", "10.0.0.4", "10.0.0.5"]);
  assert.equal(HUNT.appendSample(list, null, 3).length, 3, "非法样本不追加");
  const clean = HUNT.normalizeSamples([
    null, "x", { ip: "" }, { ip: "1.2.3.4", lastMs: "bad", hit: 1, hops: "x" },
  ]);
  assert.equal(clean.length, 1);
  assert.equal(clean[0].lastMs, null);
  assert.equal(clean[0].hit, true);
  assert.equal(clean[0].hops, 0);
});

/* ================= ③ 按 (ip, line) 聚合 ================= */

test("聚合：抖动只按 (IP, 线路, 时段) 三元组算、跨时段绝不混算；命中按 (ip, line) 跨时段累加", () => {
  const samples = [
    mkSample({ period: "晚高峰", hit: true, lastMs: 205.4 }),
    mkSample({ period: "晚高峰", hit: true, lastMs: 210.4 }),
    mkSample({ period: "深夜", hit: false, lastMs: 300 }),          /* 未命中但延迟有效，进本时段抖动窗口 */
    mkSample({ line: "电信公司", period: "晚高峰", hit: false, lastMs: 100 }),
    mkSample({ ip: "2.2.2.2", line: "联通家宽", hit: false, lastMs: null, confidence: "追踪失败" }),
  ];
  const agg = HUNT.aggregateSamples(samples);
  const peak = agg.triples[HUNT.huntKey("162.159.128.34", "联通家宽", "晚高峰")];
  assert.equal(peak.rounds, 2);
  assert.equal(peak.jitter, "3.5", "同三元组 [205.4,210.4] 样本标准差 3.5");
  assert.equal(peak.jitter, HUNT.jitterText([205.4, 210.4]));
  assert.notEqual(peak.jitter, HUNT.jitterText([205.4, 210.4, 300]), "不能把深夜的 300ms 混进来");
  const deep = agg.triples[HUNT.huntKey("162.159.128.34", "联通家宽", "深夜")];
  assert.equal(deep.jitter, "—", "深夜只有 1 个样本，不能拿晚高峰的样本凑数");
  assert.equal(deep.sampleCount, 1);
  /* 命中次数：(ip, line) 跨时段累计，带 by_slot */
  const lin = agg.lines[HUNT.huntLineKey("162.159.128.34", "联通家宽")];
  assert.equal(lin.rounds, 3);
  assert.equal(lin.total, 2, "命中次数跨时段累加");
  assert.deepEqual(lin.by_slot, { 晚高峰: 2 });
  assert.equal(lin.last_hit_slot, "晚高峰");
  assert.equal(lin.crossSlotHit, false, "深夜只有未命中，不算跨时段命中");
  assert.deepEqual(agg.hitSummary("162.159.128.34", "联通家宽"), { total: 2, by_slot: { 晚高峰: 2 }, last_hit_slot: "晚高峰" });
  const tel = agg.lines[HUNT.huntLineKey("162.159.128.34", "电信公司")];
  assert.equal(tel.rounds, 1);
  assert.equal(tel.total, 0);
  assert.equal(agg.triples[HUNT.huntKey("162.159.128.34", "电信公司", "晚高峰")].jitter, "—");
  const fail = agg.lines[HUNT.huntLineKey("2.2.2.2", "联通家宽")];
  assert.equal(fail.rounds, 1);
  assert.equal(agg.triples[HUNT.huntKey("2.2.2.2", "联通家宽", "晚高峰")].jitter, "—", "失败样本不进抖动");
});

test("buildRecordRows 传 samples：抖动取本行 (IP,线路,时段) 的窗口值，备注带分时段命中", () => {
  const samples = [
    mkSample({ period: "晚高峰", hit: true, lastMs: 205.4 }),
    mkSample({ period: "晚高峰", hit: true, lastMs: 210.4 }),
  ];
  const rows = HUNT.buildRecordRows([{ ip: "162.159.128.34", result: SAMPLE_RESULT }], { line: "联通家宽", period: "晚高峰" }, { samples });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].jitter, "3.5");
  assert.equal(rows[0].hitCount, 2);
  assert.deepEqual(rows[0].hitSummary, { total: 2, by_slot: { 晚高峰: 2 }, last_hit_slot: "晚高峰" });
  assert.match(rows[0].note, /累计 2 次测量，命中 2 次（分时段：晚高峰 2）/);

  /* 同一 IP 换成深夜：样本里没有深夜，抖动必须是「—」，不能拿晚高峰凑 */
  const other = HUNT.buildRecordRows([{ ip: "162.159.128.34", result: SAMPLE_RESULT }], { line: "联通家宽", period: "深夜" }, { samples });
  assert.equal(other[0].jitter, "—");

  const single = HUNT.buildRecordRows([{ ip: "162.159.128.34", result: SAMPLE_RESULT }], { line: "联通家宽", period: "晚高峰" });
  assert.equal(single[0].jitter, "—", "单次测量抖动无定义");
  assert.equal(single[0].hitCount, 1);
});

test("rowsFromSamples：历史明细逐条保留（不合并），抖动只看同三元组的样本，顺序按记录时间", () => {
  const samples = [
    mkSample({ period: "晚高峰", at: "2026-12-05T20:00:00.000Z", hit: true, lastMs: 205.4 }),
    mkSample({ period: "晚高峰", at: "2026-12-05T20:20:00.000Z", hit: false, lastMs: 215.4 }),
    mkSample({ period: "深夜", at: "2026-12-05T23:30:00.000Z", hit: true, lastMs: 300 }),
  ];
  const rows = HUNT.rowsFromSamples(samples);
  assert.equal(rows.length, 3, "三条测量必须三条明细");
  assert.deepEqual(rows.map((r) => r.period), ["晚高峰", "晚高峰", "深夜"]);
  rows.slice(0, 2).forEach((r) => {
    assert.equal(r.jitter, "7.1"); /* [205.4,215.4] 样本标准差 sqrt(50)=7.071 → 7.1 */
    assert.equal(r.hitCount, 2);
  });
  assert.equal(rows[2].jitter, "—", "深夜只有 1 个样本");
  assert.equal(rows[2].hitCount, 2);
  assert.deepEqual(rows[2].hitSummary.by_slot, { 晚高峰: 1, 深夜: 1 });
  assert.equal(rows[2].crossSlotHit, true, "晚高峰 + 深夜各 1 次命中 = 跨时段命中");
  assert.match(rows[2].note, /累计 3 次测量（2 个时段），命中 2 次（分时段：晚高峰 1、深夜 1；跨时段命中）/);
});

/* ================= ④ CSV / Markdown 12 列（前 11 列不变 + 分时段命中） ================= */

test("CSV：前 11 列顺序对齐 §3.4，第 12 列是分时段命中 JSON；BOM + CRLF", () => {
  const samples = [
    mkSample({ period: "晚高峰", hit: true, lastMs: 205.4 }),
    mkSample({ period: "晚高峰", hit: true, lastMs: 210.4 }),
  ];
  const csv = HUNT.rowsToCsv(HUNT.rowsFromSamples(samples));
  assert.ok(csv.startsWith("\ufeff"), "CSV 必须带 UTF-8 BOM");
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines.length, 4, "表头 + 2 行 + 末尾空串");
  assert.equal(lines[3], "", "CRLF 结尾");
  assert.equal(lines[0], "IP/前缀,线路,时段,跳数,出境跳,优质ASN(含59.43标注),置信度,终点延迟ms,抖动,命中次数,备注,分时段命中");
  const cells = lines[1].split(",");
  assert.equal(cells.length, 12);
  assert.equal(cells[0], "162.159.128.34");
  assert.equal(cells[7], "205.4");
  assert.equal(cells[8], "3.5");
  assert.equal(cells[9], "2");
  assert.equal(cells[11], '"{""晚高峰"":2}"', "第 12 列是 by_slot JSON（CSV 引号转义）");
  assert.deepEqual(HUNT.RECORD_COLUMNS.slice(0, 11), [
    "IP/前缀", "线路", "时段", "跳数", "出境跳", "优质ASN(含59.43标注)", "置信度", "终点延迟ms", "抖动", "命中次数", "备注",
  ]);
  assert.equal(HUNT.RECORD_COLUMNS.length, 12);
});

test("Markdown：12 列表头 + 分隔行，管道符转义；命中次数是整数", () => {
  const rows = HUNT.rowsFromSamples([mkSample({ ip: "a|b", note: "x|y" })]);
  const md = HUNT.rowsToMarkdown(rows);
  const lines = md.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.equal((lines[0].match(/\|/g) || []).length, 13, "12 列 = 13 个竖线");
  assert.ok(lines[0].includes("| 抖动 | 命中次数 | 备注 | 分时段命中 |"));
  assert.ok(md.includes("a\\|b"));
  assert.ok(md.includes("x\\|y"));
  assert.match(lines[2], /\| 1 \|/, "命中次数列应为 1");
});

/* ================= ⑤ 接线（前端表格 / 持久化 / __error） ================= */

test("接线：每条追踪结果都记样本并持久化，导出走全部历史样本", () => {
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("recordHuntSample(ip, r)"), "routeRequest 成功后应记样本");
  assert.ok(d.includes("H.appendSample(huntSamples(), sample, H.HUNT_SAMPLE_MAX)"), "样本应追加并受上限约束");
  assert.ok(d.includes("huntSamples: []"), "DS 默认值缺 huntSamples");
  assert.ok(d.includes("huntSessionAt: 0"), "DS 默认值缺 huntSessionAt");
  assert.ok(d.includes("H.rowsFromSamples(huntSamples())"), "导出应走全部历史明细");
  assert.ok(d.includes("function renderHuntTable()"));
  assert.ok(d.includes("startNewHuntRound"));
  assert.ok(d.includes("clearHuntRecords"));
  /* 同步抛错不能再被标成「未验（已停止）」：判定在 tracehunt.finishRouteRun，样本由它回传 */
  const h = fs.readFileSync(HUNT_JS, "utf8");
  assert.ok(h.includes('"trace-exception:"'), "同步抛错应标成追踪失败");
  assert.ok(h.includes("__error"), "应识别 runPool 的 __error 结果");
  assert.ok(d.includes("fin.samples.forEach"), "finishRouteRun 回传的失败样本要写进 huntSamples");
  assert.equal(fs.readFileSync(DESKTOP_JS, "utf8"), fs.readFileSync(RENDERER_JS, "utf8"));
  assert.equal(fs.readFileSync(HUNT_JS, "utf8"), fs.readFileSync(HUNT_RENDERER_JS, "utf8"));
});

test("接线：前端有 12 列表格与「新一轮 / 清空记录」按钮，说明写清公式", () => {
  const html = fs.readFileSync(RENDERER, "utf8");
  assert.ok(html.includes('id="yxHuntTable"'));
  assert.ok(html.includes('id="yxHuntTableBody"'));
  assert.ok(html.includes('id="yxHuntSummary"'));
  assert.ok(html.includes('id="yxHuntNewBtn"'));
  assert.ok(html.includes('id="yxHuntClearBtn"'));
  for (const h of ["IP/前缀", "线路", "时段", "跳数", "出境跳", "优质ASN", "置信度", "终点延迟ms", "抖动", "命中次数", "备注", "分时段命中"]) {
    assert.ok(html.includes("<th>" + h + "</th>"), "表头缺 " + h);
  }
  assert.ok(html.includes("样本标准差（分母 n−1"));
  assert.equal(html, fs.readFileSync(ROOT_HTML, "utf8"));
});

/* ================= ⑥ 更新器走 electron.net ================= */

test("更新器：优先 electron.net.request，非 Electron / forceNode 回退 Node，规则没丢", () => {
  const u = fs.readFileSync(UPDATER, "utf8");
  assert.ok(u.includes("function resolveNetModule(deps)"));
  assert.ok(u.includes("process.versions.electron"));
  assert.ok(u.includes('require("electron")'));
  assert.ok(u.includes('net.request({ url, method: "GET", redirect: "manual" })'), "必须用 net.request 并自己数重定向");
  assert.ok(u.includes("const MAX_REDIRECTS = 5"));
  assert.ok(u.includes("function nodeDownloadToFile("), "Node 回退路径要保留");
  assert.ok(u.includes("function netDownloadToFile("));
  assert.ok(u.includes('"sha256-mismatch"'), "SHA256 校验不能被改掉");
  assert.ok(u.includes('error: "download-failed:"'), ".part 清理与错误码保留");
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  assert.ok(pkg.scripts.test.includes("test/updater-net.test.js"));
  assert.ok(pkg.scripts.test.includes("test/v138-hunt.test.js"));
});

/* ================= ⑦ 收尾 / 发版纪律 ================= */

test("AS23764 已从国内普通段移出：label 是 CTGNet，rule C 不再跳过它", () => {
  const c = nr.classifyHop("203.0.113.7", { asn: 23764 });
  assert.equal(c.tier, "other");
  assert.match(c.label, /CTGNet/);
  const src = fs.readFileSync(path.join(ROOT, "netroute.js"), "utf8");
  assert.ok(!/DOMESTIC_BACKBONE_LABELS = \[[^\]]*"CTG"/.test(src));
});

/* updates.json 由发布流程改（不要手改版本号）：这里只断言不变量，不锁死具体版本——
   1.3.4、1.3.8 两次都是发版后清单被 release job 回写、写死版本的断言变红，才改的测试；
   1.3.9 起改成不变量：清单版本不得超前于桌面版 package.json（超前即提前写了未发版的版本），
   其余自洽性（下载地址含该版本、SHA256 为 64 位十六进制）与 v25-sync.test.js 同源。 */
test("发版纪律：updates.json 的 windows 版本不超前于桌面版（只断言不变量，不锁死版本）", () => {
  const m = JSON.parse(fs.readFileSync(UPDATES, "utf8"));
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  const v = m.windows.version;
  assert.match(v, /^\d+\.\d+\.\d+$/, "清单版本应为合法 semver");
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number);
    const pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  assert.ok(cmp(v, pkg.version) <= 0, "清单版本不能超前于桌面版 package.json，否则就是提前写了未发版的版本");
  assert.ok(m.windows.downloadUrl.endsWith("youxuan-desktop-" + v + "-portable.exe"), "下载地址必须与清单版本一致");
  assert.match(m.windows.sha256, /^[0-9a-f]{64}$/);
});

/* ================= ⑧ 1.3.8 评审直接修复 ================= */

test("评审修复 9.5：CUG 备注措辞已改成「未计入三网命中」", () => {
  const h = fs.readFileSync(HUNT_JS, "utf8");
  assert.ok(h.includes("路径有优质段（CUG 等）但未计入三网命中"));
  assert.ok(!h.includes("路径有优质段但不在出境跳后"), "旧措辞不应残留");
  const hr = fs.readFileSync(path.join(ROOT, "renderer", "tracehunt.js"), "utf8");
  assert.equal(hr, h, "两份 tracehunt.js 须一致");
});

test("评审修复 9.4：中途停止时没轮到的行标「未验（已停止）」，不留上一轮旧值（1.3.9 移进 tracehunt.finishRouteRun）", () => {
  const h = fs.readFileSync(HUNT_JS, "utf8");
  assert.ok(h.includes("function finishRouteRun("), "收尾对齐应抽成可测的纯函数");
  assert.ok(h.includes("started = !raw.cancelled"), "取消短路的伪结果不算真正验过");
  assert.ok(h.includes('{ ok: false, error: "cancelled", cancelled: true }'), "没轮到的行要标取消");
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("H.finishRouteRun(routeOrder, routeResults, res, { cancelled: routeCancel })"), "traceList 收尾应调 finishRouteRun");
  assert.ok(d.includes("没开跑的条目在 results 里是 undefined"), "注释应写清为什么用 results 判没轮到");
  assert.ok(d.includes("if (routeCancel) {") || d.includes("cancelled: routeCancel"), "取消标记要传下去");
  const r = fs.readFileSync(RENDERER_JS, "utf8");
  assert.equal(r, d, "两份 desktop.js 须一致");
});
