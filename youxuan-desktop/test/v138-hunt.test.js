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

test("聚合：同线路跨时段命中累加，抖动用全部成功样本；不同线路完全隔离", () => {
  const samples = [
    mkSample({ period: "晚高峰", hit: true, lastMs: 205.4 }),
    mkSample({ period: "深夜", hit: true, lastMs: 210.4 }),
    mkSample({ period: "深夜", hit: false, lastMs: 300 }),          /* 未命中但延迟有效，进抖动样本 */
    mkSample({ line: "电信公司", period: "晚高峰", hit: false, lastMs: 100 }),
    mkSample({ ip: "2.2.2.2", line: "联通家宽", hit: false, lastMs: null, confidence: "追踪失败" }),
  ];
  const agg = HUNT.aggregateSamples(samples);
  const a = agg[HUNT.huntKey("162.159.128.34", "联通家宽")];
  assert.equal(a.rounds, 3);
  assert.equal(a.hits, 2, "命中次数跨时段累加");
  assert.deepEqual(a.periods, ["晚高峰", "深夜"]);
  assert.deepEqual(a.hitPeriods, ["晚高峰", "深夜"]);
  assert.equal(a.jitter, HUNT.jitterText([205.4, 210.4, 300]));
  const b = agg[HUNT.huntKey("162.159.128.34", "电信公司")];
  assert.equal(b.rounds, 1);
  assert.equal(b.hits, 0);
  assert.equal(b.jitter, "—");
  const c = agg[HUNT.huntKey("2.2.2.2", "联通家宽")];
  assert.equal(c.rounds, 1);
  assert.equal(c.jitter, "—", "失败样本不进抖动");
});

test("buildRecordRows 传 samples：每一行都填上聚合值，备注补累计句；不传时单次结果抖动「—」、命中 1", () => {
  const samples = [
    mkSample({ period: "晚高峰", hit: true, lastMs: 205.4 }),
    mkSample({ period: "深夜", hit: true, lastMs: 210.4 }),
  ];
  const rows = HUNT.buildRecordRows([{ ip: "162.159.128.34", result: SAMPLE_RESULT }], { line: "联通家宽", period: "深夜" }, { samples });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].jitter, "3.5");
  assert.equal(rows[0].hitCount, 2);
  assert.match(rows[0].note, /累计 2 次测量（2 个时段），命中 2 次/);

  const single = HUNT.buildRecordRows([{ ip: "162.159.128.34", result: SAMPLE_RESULT }], { line: "联通家宽", period: "晚高峰" });
  assert.equal(single[0].jitter, "—", "单次测量抖动无定义");
  assert.equal(single[0].hitCount, 1);
});

test("rowsFromSamples：历史明细逐条保留（不合并），附带聚合值，顺序按记录时间", () => {
  const samples = [
    mkSample({ period: "晚高峰", at: "2026-12-05T20:00:00.000Z", hit: true, lastMs: 205.4 }),
    mkSample({ period: "深夜", at: "2026-12-05T23:30:00.000Z", hit: false, lastMs: 215.4 }),
  ];
  const rows = HUNT.rowsFromSamples(samples);
  assert.equal(rows.length, 2, "两条测量必须两条明细");
  assert.deepEqual(rows.map((r) => r.period), ["晚高峰", "深夜"]);
  rows.forEach((r) => {
    assert.equal(r.jitter, "7.1"); /* [205.4,215.4] 样本标准差 sqrt(50)=7.071 → 7.1 */
    assert.equal(r.hitCount, 1);
    assert.match(r.note, /累计 2 次测量/);
  });
});

/* ================= ④ CSV / Markdown 11 列 ================= */

test("CSV：11 列顺序对齐 §3.4，BOM + CRLF；抖动/命中次数是可直接筛选的值", () => {
  const samples = [
    mkSample({ period: "晚高峰", hit: true, lastMs: 205.4 }),
    mkSample({ period: "深夜", hit: true, lastMs: 210.4 }),
  ];
  const csv = HUNT.rowsToCsv(HUNT.rowsFromSamples(samples));
  assert.ok(csv.startsWith("\ufeff"), "CSV 必须带 UTF-8 BOM");
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines.length, 4, "表头 + 2 行 + 末尾空串");
  assert.equal(lines[3], "", "CRLF 结尾");
  assert.equal(lines[0], "IP/前缀,线路,时段,跳数,出境跳,优质ASN(含59.43标注),置信度,终点延迟ms,抖动,命中次数,备注");
  const cells = lines[1].split(",");
  assert.equal(cells.length, 11);
  assert.equal(cells[0], "162.159.128.34");
  assert.equal(cells[7], "205.4");
  assert.equal(cells[8], "3.5");
  assert.equal(cells[9], "2");
  assert.deepEqual(HUNT.RECORD_COLUMNS, [
    "IP/前缀", "线路", "时段", "跳数", "出境跳", "优质ASN(含59.43标注)", "置信度", "终点延迟ms", "抖动", "命中次数", "备注",
  ]);
});

test("Markdown：11 列表头 + 分隔行，管道符转义；命中次数是整数", () => {
  const rows = HUNT.rowsFromSamples([mkSample({ ip: "a|b", note: "x|y" })]);
  const md = HUNT.rowsToMarkdown(rows);
  const lines = md.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.equal((lines[0].match(/\|/g) || []).length, 12, "11 列 = 12 个竖线");
  assert.ok(lines[0].includes("| 抖动 | 命中次数 | 备注 |"));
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
  /* 同步抛错不能再被标成「未验（已停止）」 */
  assert.ok(d.includes('"trace-exception:"'), "同步抛错应标成追踪失败");
  assert.ok(d.includes("raw.__error"), "应识别 runPool 的 __error 结果");
  assert.equal(fs.readFileSync(DESKTOP_JS, "utf8"), fs.readFileSync(RENDERER_JS, "utf8"));
  assert.equal(fs.readFileSync(HUNT_JS, "utf8"), fs.readFileSync(HUNT_RENDERER_JS, "utf8"));
});

test("接线：前端有 11 列表格与「新一轮 / 清空记录」按钮，说明写清公式", () => {
  const html = fs.readFileSync(RENDERER, "utf8");
  assert.ok(html.includes('id="yxHuntTable"'));
  assert.ok(html.includes('id="yxHuntTableBody"'));
  assert.ok(html.includes('id="yxHuntSummary"'));
  assert.ok(html.includes('id="yxHuntNewBtn"'));
  assert.ok(html.includes('id="yxHuntClearBtn"'));
  for (const h of ["IP/前缀", "线路", "时段", "跳数", "出境跳", "优质ASN", "置信度", "终点延迟ms", "抖动", "命中次数", "备注"]) {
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

test("发版纪律：updates.json 的 windows 仍指已发版的 1.3.7，不提前写 1.3.8", () => {
  const m = JSON.parse(fs.readFileSync(UPDATES, "utf8"));
  assert.equal(m.windows.version, "1.3.7", "1.3.8 未发版前不能改清单，否则线上 1.3.7 用户会下 404");
  assert.ok(m.windows.downloadUrl.includes("1.3.7"), "下载地址必须与清单版本一致");
  assert.ok(m._note.includes("1.3.7"));
});

/* ================= ⑧ 1.3.8 评审直接修复 ================= */

test("评审修复 9.5：CUG 备注措辞已改成「未计入三网命中」", () => {
  const h = fs.readFileSync(HUNT_JS, "utf8");
  assert.ok(h.includes("路径有优质段（CUG 等）但未计入三网命中"));
  assert.ok(!h.includes("路径有优质段但不在出境跳后"), "旧措辞不应残留");
  const hr = fs.readFileSync(path.join(ROOT, "renderer", "tracehunt.js"), "utf8");
  assert.equal(hr, h, "两份 tracehunt.js 须一致");
});

test("评审修复 9.4：中途停止时没轮到的行标「未验（已停止）」，不留上一轮旧值", () => {
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("没开跑的条目在 results 里是 undefined"), "应按 results 判没轮到");
  assert.ok(d.includes("started = !raw.cancelled"), "取消短路的伪结果不算真正验过");
  assert.ok(d.includes("if (routeCancel) {"), "只在取消时清旧值，正常跑完不受影响");
  const r = fs.readFileSync(RENDERER_JS, "utf8");
  assert.equal(r, d, "两份 desktop.js 须一致");
});
