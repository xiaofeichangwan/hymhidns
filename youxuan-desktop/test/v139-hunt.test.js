/**
 * test/v139-hunt.test.js — 1.3.9：抖动三元组 + 最近 10 次滚动窗口、命中次数 by_slot、
 * 同/跨时段碰撞对比、__error 行为级测试、版本号（node:test）
 *
 * 依据：《1.3.8 评审终审日志》P1（抖动分组键 + 滚动窗口）、P2（命中次数结构化 by_slot）、
 * P2 测试缺口（碰撞对比 + __error 行为级）。
 * 聚合 / 收尾逻辑全部直接从 tracehunt.js require 来测；接线部分读交付文件做静态断言。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const HUNT = require("../tracehunt");

const RENDERER = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML = path.join(ROOT, "index.html");
const DESKTOP_JS = path.join(ROOT, "desktop.js");
const RENDERER_JS = path.join(ROOT, "renderer", "desktop.js");
const HUNT_JS = path.join(ROOT, "tracehunt.js");
const HUNT_RENDERER_JS = path.join(ROOT, "renderer", "tracehunt.js");
const PKG = path.join(ROOT, "package.json");
const LOCK = path.join(ROOT, "package-lock.json");
const UPDATES = path.join(ROOT, "updates.json");
const README = path.join(ROOT, "README.md");
const SYNC_RULES = path.join(ROOT, "SYNC-RULES.md");

const IP = "162.159.128.34";
const LINE = "联通家宽";

function mkSample(o) {
  return Object.assign({
    ip: IP,
    line: LINE,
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

const HIT_RESULT = {
  ok: true,
  target: IP,
  hops: [
    { idx: 1, ip: "192.168.1.1", ms: 1, private: true },
    { idx: 2, ip: "219.158.1.1", ms: 5, carrier: "cu", tier: "backbone", label: "169" },
    { idx: 3, ip: "59.43.16.166", ms: 30, carrier: "ct", tier: "premium", label: "CN2" },
    { idx: 4, ip: "59.43.182.73", ms: 31, carrier: "ct", tier: "premium", label: "CN2" },
    { idx: 5, ip: IP, ms: 205.4, carrier: null, tier: "cdn", label: "Cloudflare" },
  ],
  ruleC: {
    hit: true, confidence: "high", exitHop: 3,
    premiumHops: [
      { idx: 3, ip: "59.43.16.166", label: "CN2", carrier: "ct", asn: null },
      { idx: 4, ip: "59.43.182.73", label: "CN2", carrier: "ct", asn: null },
    ],
    consecutive: 2, unknownHops: 0, publicHops: 4, unknownRatio: 0, reasons: [],
  },
  lookupSkipped: 0,
  degraded: null,
};

/* ================= ① 抖动：三元组分组，跨时段不混算 ================= */

test("抖动：跨时段混算会虚高（评审实算 70.7 / 55.5），三元组分组后各时段单独为「—」", () => {
  /* 先把评审日志里的对照钉死：n=2 跨时段 70.71、同时段 7.07；六数混算 ≈55.50 */
  assert.equal(HUNT.jitterText([300, 200]), "70.7");
  assert.equal(HUNT.jitterText([300, 310]), "7.1");
  assert.equal(HUNT.jitterText([290, 300, 310]), "10.0");
  assert.equal(HUNT.jitterText([190, 200, 210]), "10.0");
  assert.equal(HUNT.jitterText([290, 300, 310, 190, 200, 210]), "55.5");

  const samples = [
    mkSample({ period: "晚高峰", lastMs: 300 }),
    mkSample({ period: "晚高峰", lastMs: 310 }),
    mkSample({ period: "深夜", lastMs: 200 }),
  ];
  const agg = HUNT.aggregateSamples(samples);
  const peak = agg.triples[HUNT.huntKey(IP, LINE, "晚高峰")];
  const deep = agg.triples[HUNT.huntKey(IP, LINE, "深夜")];
  assert.equal(peak.jitter, "7.1", "晚高峰只看自己的 [300,310]");
  assert.equal(deep.jitter, "—", "深夜只有 1 个样本，不能借晚高峰的样本");
  assert.notEqual(peak.jitter, "55.5", "六数混算的值绝不能出现在三元组结果里");

  /* 键必须带时段：同 IP 同线路不同时段不能是同一个键 */
  assert.notEqual(HUNT.huntKey(IP, LINE, "晚高峰"), HUNT.huntKey(IP, LINE, "深夜"));
  assert.notEqual(HUNT.huntKey(IP, LINE, "晚高峰"), HUNT.huntKey(IP, LINE, ""));
  assert.equal(HUNT.huntKey(IP, LINE, "晚高峰"), HUNT.huntKey(IP, LINE, "晚高峰"));
  /* 线路仍是键的一部分 */
  assert.notEqual(HUNT.huntKey(IP, "联通家宽", "晚高峰"), HUNT.huntKey(IP, "电信公司", "晚高峰"));
});

test("抖动：只取最近 10 次有效成功样本（滚动窗口），失败样本不占窗口", () => {
  assert.equal(HUNT.HUNT_JITTER_WINDOW, 10);
  const old = [999, 1000];                              /* 2 个很早的离群样本 */
  const recent = [];                                    /* 最后 10 个围绕 200ms */
  for (let i = 0; i < 10; i++) recent.push(200 + (i % 2 === 0 ? -5 : 5)); /* 195/205 交替 */
  const samples = old.concat(recent).map(function (ms) { return mkSample({ lastMs: ms }); });
  const agg = HUNT.aggregateSamples(samples);
  const t = agg.triples[HUNT.huntKey(IP, LINE, "晚高峰")];
  assert.equal(t.sampleCount, HUNT.HUNT_JITTER_WINDOW, "窗口内只留 10 个");
  assert.equal(t.rounds, 12, "测量次数仍是 12（窗口只影响抖动）");
  assert.deepEqual(t.latencies, recent, "留下的是最后 10 个，顺序不变");
  assert.equal(t.jitter, HUNT.jitterText(recent));
  assert.notEqual(t.jitter, HUNT.jitterText(old.concat(recent)), "旧离群值必须退出窗口");

  /* 边界：正好 10 个时不再裁 */
  const exactly = recent.map(function (ms) { return mkSample({ lastMs: ms }); });
  assert.equal(HUNT.aggregateSamples(exactly).triples[HUNT.huntKey(IP, LINE, "晚高峰")].sampleCount, 10);
  /* 第 11 个进来，最老的被挤掉 */
  const eleven = samples.slice(1);  /* 1 个旧的（1000）+ 10 个 recent = 11 个 */
  const t11 = HUNT.aggregateSamples(eleven).triples[HUNT.huntKey(IP, LINE, "晚高峰")];
  assert.equal(t11.rounds, 11);
  assert.deepEqual(t11.latencies, recent, "1000 进来后被挤出去了");
  assert.equal(t11.sampleCount, 10);

  /* 失败样本（lastMs=null）不占滚动的 10 个名额 */
  const mixed = recent.slice(0, 3).map(function (ms) { return mkSample({ lastMs: ms }); })
    .concat([mkSample({ lastMs: null, hit: false, confidence: "追踪失败" }),
      mkSample({ lastMs: null, hit: false, confidence: "追踪失败" })]);
  const tm = HUNT.aggregateSamples(mixed).triples[HUNT.huntKey(IP, LINE, "晚高峰")];
  assert.equal(tm.sampleCount, 3, "只有有效延迟进窗口，失败的不占名额");
  assert.equal(tm.rounds, 5);
  assert.equal(tm.jitter, HUNT.jitterText([195, 205, 195]), "只拿 3 个有效延迟算（5.8）");
  assert.equal(tm.jitter, "5.8");

  /* 滚动窗口的纯函数单独测 */
  assert.deepEqual(HUNT.jitterWindow([1, 2, 3]), [1, 2, 3]);
  const w = [];
  for (let i = 1; i <= 15; i++) w.push(i);
  assert.deepEqual(HUNT.jitterWindow(w), w.slice(5));
});

test("抖动：窗口内 n<2 一律「—」；n≥2 才出值（1 位小数）", () => {
  const one = HUNT.aggregateSamples([mkSample({ lastMs: 200 })]).triples[HUNT.huntKey(IP, LINE, "晚高峰")];
  assert.equal(one.jitter, "—");
  const two = HUNT.aggregateSamples([mkSample({ lastMs: 300 }), mkSample({ lastMs: 310 })]).triples[HUNT.huntKey(IP, LINE, "晚高峰")];
  assert.equal(two.jitter, "7.1");
  /* 1 成功 + 1 失败 → 仍是「—」 */
  const oneOk = HUNT.aggregateSamples([mkSample({ lastMs: 200 }), mkSample({ lastMs: null, hit: false })]).triples[HUNT.huntKey(IP, LINE, "晚高峰")];
  assert.equal(oneOk.jitter, "—");
  /* 行上也是如此：同一时段只有 1 次测量 → 「—」 */
  const rows = HUNT.rowsFromSamples([mkSample({ lastMs: 200 })]);
  assert.equal(rows[0].jitter, "—");
});

/* ================= ② 命中次数：by_slot 结构化 + A/B 碰撞对比 ================= */

function rowsOf(samples) { return HUNT.rowsFromSamples(samples); }

/** 按 CSV 规则拆一行（尊重双引号里的逗号） */
function splitCsvLine(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else { quoted = false; }
      } else { cur += ch; }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      out.push(cur); cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

test("命中次数：total 是命中次数（不是测量次数），带 by_slot 与 last_hit_slot", () => {
  const samples = [
    mkSample({ period: "晚高峰", hit: true }),
    mkSample({ period: "晚高峰", hit: false }),
    mkSample({ period: "深夜", hit: true }),
  ];
  const agg = HUNT.aggregateSamples(samples);
  const lin = agg.lines[HUNT.huntLineKey(IP, LINE)];
  assert.equal(lin.rounds, 3, "测量 3 次");
  assert.equal(lin.total, 2, "命中 2 次，不是 3 次测量");
  assert.deepEqual(lin.by_slot, { 晚高峰: 1, 深夜: 1 });
  assert.equal(lin.last_hit_slot, "深夜", "最近一次命中的时段");
  assert.equal(lin.crossSlotHit, true);
  assert.deepEqual(agg.hitSummary(IP, LINE), { total: 2, by_slot: { 晚高峰: 1, 深夜: 1 }, last_hit_slot: "深夜" });

  /* 没命中过的 (ip, line) */
  assert.deepEqual(agg.hitSummary("9.9.9.9", LINE), { total: 0, by_slot: {}, last_hit_slot: "" });

  /* 判定式：≥2 个时段各有命中且命中 ≥2 次 */
  assert.equal(HUNT.isCrossSlotHit({ total: 2, by_slot: { 晚高峰: 1, 深夜: 1 } }), true);
  assert.equal(HUNT.isCrossSlotHit({ total: 2, by_slot: { 晚高峰: 2 } }), false, "2 次命中都在同一时段");
  assert.equal(HUNT.isCrossSlotHit({ total: 1, by_slot: { 晚高峰: 1 } }), false);
  assert.equal(HUNT.isCrossSlotHit({ total: 3, by_slot: { "": 3 } }), false, "没标时段的样本不算一个时段");

  /* 返回的是副本：改它不能影响聚合内部状态 */
  const copy = agg.hitSummary(IP, LINE);
  copy.by_slot["晚高峰"] = 99;
  copy.total = 99;
  assert.deepEqual(agg.hitSummary(IP, LINE), { total: 2, by_slot: { 晚高峰: 1, 深夜: 1 }, last_hit_slot: "深夜" });
});

test("碰撞对比 A/B：备注、by_slot、跨时段判定、CSV 行都必须能区分", () => {
  /* A：晚高峰 2 命中 + 深夜 1 未命中 */
  const A = [
    mkSample({ period: "晚高峰", hit: true, lastMs: 200 }),
    mkSample({ period: "晚高峰", hit: true, lastMs: 210 }),
    mkSample({ period: "深夜", hit: false, lastMs: 190 }),
  ];
  /* B：晚高峰 1 命中 1 未命中 + 深夜 1 命中 */
  const B = [
    mkSample({ period: "晚高峰", hit: true, lastMs: 200 }),
    mkSample({ period: "晚高峰", hit: false, lastMs: 210 }),
    mkSample({ period: "深夜", hit: true, lastMs: 190 }),
  ];
  const rowsA = rowsOf(A);
  const rowsB = rowsOf(B);
  const a = rowsA[0];
  const b = rowsB[0];

  /* 1.3.8 的碰撞点：两条记录都是「累计 3 次测量（2 个时段），命中 2 次」 */
  assert.equal(a.rounds, b.rounds, "测量次数相同（3）");
  assert.equal(a.periodCount, b.periodCount, "时段数相同（2）");
  assert.equal(a.hitCount, b.hitCount, "命中次数相同（2）");
  /* 结构化明细不同 */
  assert.deepEqual(a.hitSummary.by_slot, { 晚高峰: 2 });
  assert.deepEqual(b.hitSummary.by_slot, { 晚高峰: 1, 深夜: 1 });
  assert.equal(a.hitSummary.total, 2);
  assert.equal(b.hitSummary.total, 2);
  assert.equal(a.hitSummary.last_hit_slot, "晚高峰");
  assert.equal(b.hitSummary.last_hit_slot, "深夜");
  assert.equal(a.crossSlotHit, false, "A 只有晚高峰命中，不是跨时段");
  assert.equal(b.crossSlotHit, true, "B 晚高峰 + 深夜各 1 次命中");
  /* 备注文字必须不同，且各自写清分布 */
  assert.notEqual(a.note, b.note, "同一句备注 = 1.3.8 的碰撞问题没修好");
  assert.match(a.note, /分时段：晚高峰 2/);
  assert.ok(!a.note.includes("跨时段命中"), "A 不能出现跨时段命中字样");
  assert.match(b.note, /分时段：晚高峰 1、深夜 1/);
  assert.match(b.note, /跨时段命中/);

  /* CSV：命中次数列相同（都是 2），备注列不同 —— 直接筛选也能看出区别 */
  const csvA = HUNT.rowsToCsv(rowsA).split("\r\n")[1];
  const csvB = HUNT.rowsToCsv(rowsB).split("\r\n")[1];
  assert.notEqual(csvA, csvB);
  /* 第 12 列是带逗号的 JSON，必须按 CSV 规则拆行（不能直接 split(",")） */
  const colsA = splitCsvLine(csvA);
  const colsB = splitCsvLine(csvB);
  assert.equal(colsA.length, 12);
  assert.equal(colsB.length, 12);
  assert.equal(colsA[9], "2");
  assert.equal(colsB[9], "2");
  assert.ok(colsA[10].includes("晚高峰 2"));
  assert.ok(colsB[10].includes("晚高峰 1、深夜 1"));
  /* 1.3.10：第 12 列 by_slot 必须能区分 A/B，不用去解析备注 */
  assert.deepEqual(JSON.parse(colsA[11]), { 晚高峰: 2 });
  assert.deepEqual(JSON.parse(colsB[11]), { 晚高峰: 1, 深夜: 1 });

  /* Markdown 同样带得出来 */
  assert.ok(HUNT.rowsToMarkdown(rowsA).includes("分时段：晚高峰 2"));
  assert.ok(HUNT.rowsToMarkdown(rowsB).includes("分时段：晚高峰 1、深夜 1"));
});

test("by_slot 在面板与导出里都能看到：汇总函数、前 11 列不变 + 第 12 列", () => {
  assert.equal(HUNT.hitSlotText({ 晚高峰: 2 }), "晚高峰 2");
  assert.equal(HUNT.hitSlotText({ 晚高峰: 1, 深夜: 1 }), "晚高峰 1、深夜 1");
  assert.equal(HUNT.hitSlotText({ "": 2 }), "未标时段 2");
  assert.equal(HUNT.hitSummaryText({ total: 2, by_slot: { 晚高峰: 2 }, last_hit_slot: "晚高峰" }), "分时段：晚高峰 2");
  assert.equal(HUNT.hitSummaryText({ total: 2, by_slot: { 晚高峰: 1, 深夜: 1 }, last_hit_slot: "深夜" }), "分时段：晚高峰 1、深夜 1；跨时段命中");
  assert.equal(HUNT.hitSummaryText({ total: 0, by_slot: {}, last_hit_slot: "" }), "");
  assert.equal(HUNT.RECORD_COLUMNS.length, 12, "1.3.10 起: 前 11 列不变，末尾加「分时段命中」");
  assert.equal(HUNT.RECORD_COLUMNS.indexOf("抖动"), 8);
  assert.equal(HUNT.RECORD_COLUMNS.indexOf("命中次数"), 9);
  assert.equal(HUNT.RECORD_COLUMNS.indexOf("分时段命中"), 11);
});

test("面板与导出接线：表格用滚动窗口口径、备注带分时段、Markdown 头部说明新口径", () => {
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("H.HUNT_JITTER_WINDOW"), "汇总行应写明窗口大小");
  assert.ok(d.includes("hitSummaryText(r.hitSummary)"), "命中次数单元格应带分时段提示");
  assert.ok(d.includes("r.crossSlotHit"), "跨时段命中要有视觉标记");
  assert.ok(d.includes("跨时段命中 IP "), "汇总行应给跨时段命中 IP 数");
  assert.ok(d.includes("最近 10 次成功终点延迟的样本标准差"), "Markdown 头部应写清新口径");
  assert.ok(d.includes("by_slot"), "Markdown 头部应点明备注里的分时段就是 by_slot");
  const html = fs.readFileSync(RENDERER, "utf8");
  assert.ok(html.includes("最近 10 次成功终点延迟的样本标准差"));
  assert.ok(html.includes("跨时段绝不混算"));
  assert.ok(html.includes("分时段：晚高峰 2、深夜 1"));
  assert.equal(fs.readFileSync(DESKTOP_JS, "utf8"), fs.readFileSync(RENDERER_JS, "utf8"));
  assert.equal(fs.readFileSync(HUNT_JS, "utf8"), fs.readFileSync(HUNT_RENDERER_JS, "utf8"));
  assert.equal(html, fs.readFileSync(ROOT_HTML, "utf8"));
});

/* ================= ③ __error 行为级测试 ================= */

test("__error 行为级：runPool 里同步抛错 → trace-exception + 一条「追踪失败」样本，不标「未验（已停止）」", async () => {
  const ips = ["1.1.1.1", "2.2.2.2", "3.3.3.3"];
  const res = await HUNT.runPool(ips, function (ip) {
    if (ip === "2.2.2.2") throw new Error("boom");   /* 同步抛错，routeRequest 都没返回 */
    return { ok: true, target: ip, hops: [{ idx: 1, ip: "9.9.9.9", ms: 12 }], ruleC: null };
  }, { concurrency: 1 });

  /* runPool 的契约：抛错的位置放 { __error: true, message } */
  assert.deepEqual(res.results[1], { __error: true, message: "boom" });
  assert.equal(res.completed, 3, "抛错也算“跑完”，不拖着池子");

  /* 模拟 routeRequest 的行为：成功的结果会写进 routeResults，抛错的那条还停在 loading */
  const prev = {};
  ips.forEach(function (ip, i) {
    const raw = res.results[i];
    prev[ip] = (raw && !raw.__error) ? raw : { loading: true };
  });

  const fin = HUNT.finishRouteRun(ips, prev, res, { cancelled: false });
  const bad = fin.results["2.2.2.2"];
  assert.equal(bad.ok, false);
  assert.equal(bad.error, "trace-exception:boom");
  assert.notEqual(bad.cancelled, true, "绝不能标成用户停的「未验（已停止）」");
  assert.equal(bad.loading, undefined, "不能还停在 loading");
  assert.ok(!String(bad.error).includes("cancelled"));

  /* 失败样本确实回传（desktop.js 用 fin.samples 写进 huntSamples） */
  assert.equal(fin.samples.length, 1);
  assert.equal(fin.samples[0].ip, "2.2.2.2");
  const sample = HUNT.sampleFromResult(fin.samples[0].ip, fin.samples[0].result, { line: LINE, period: "晚高峰" });
  assert.equal(sample.confidence, "追踪失败", "样本置信度必须是「追踪失败」");
  assert.equal(sample.hit, false);
  assert.equal(sample.lastMs, null);
  assert.match(sample.note, /trace-exception:boom/);

  /* 写进 huntSamples 后，记录表里这条就是「追踪失败」，而且只有这一条 */
  const samples = HUNT.appendSample([], sample, HUNT.HUNT_SAMPLE_MAX);
  const rows = HUNT.rowsFromSamples(samples);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ip, "2.2.2.2");
  assert.equal(rows[0].confidence, "追踪失败");
  assert.equal(rows[0].jitter, "—");
  assert.equal(rows[0].hitCount, 0);

  /* 成功的那两条原样保留，不是失败 */
  assert.equal(fin.results["1.1.1.1"], prev["1.1.1.1"]);
  assert.equal(fin.results["3.3.3.3"], prev["3.3.3.3"]);
  assert.equal(fin.results["1.1.1.1"].ok, true);
});

test("__error 行为级：worker 异步 reject 也一样（runPool 的拒绝分支）", async () => {
  const res = await HUNT.runPool(["a"], function () { return Promise.reject(new Error("async-boom")); }, { concurrency: 1 });
  const fin = HUNT.finishRouteRun(["a"], { a: { loading: true } }, res, { cancelled: false });
  assert.equal(fin.results.a.error, "trace-exception:async-boom");
  assert.equal(fin.samples.length, 1);
  assert.equal(fin.samples[0].result.cancelled, undefined);
});

test("finishRouteRun：正常跑完不动已验结果，不产生样本", () => {
  const ips = ["a", "b"];
  const prev = { a: { ok: true, summary: "a" }, b: { ok: false, error: "trace-failed" } };
  const res = { results: [prev.a, prev.b], started: 2, completed: 2, stopped: false };
  const fin = HUNT.finishRouteRun(ips, prev, res, { cancelled: false });
  assert.deepEqual(fin.results.a, prev.a);
  assert.deepEqual(fin.results.b, prev.b);
  assert.equal(fin.samples.length, 0);
});

test("finishRouteRun：中途停止只清没轮到的行，旧值不许留（§九 9.4）", () => {
  const ips = ["a", "b", "c", "d"];
  const prev = {
    a: { ok: true, summary: "a 已经验完" },
    b: { ok: true, summary: "b 在飞的时候跑完了" },
    c: { loading: true },
    d: { ok: true, summary: "上一轮的旧值" },
  };
  const res = {
    results: [{ ok: true, summary: "a 已经验完" }, { ok: true, summary: "b 在飞的时候跑完了" }, { ok: false, error: "cancelled", cancelled: true }],
    started: 3, completed: 2, stopped: true,
  };
  const fin = HUNT.finishRouteRun(ips, prev, res, { cancelled: true });
  assert.deepEqual(fin.results.a, prev.a, "验完的保留");
  assert.deepEqual(fin.results.b, prev.b, "验完的保留");
  assert.equal(fin.results.c.cancelled, true, "开跑即被取消短路");
  assert.equal(fin.results.d.cancelled, true, "没开跑的不能留上一轮旧值");
  assert.notDeepEqual(fin.results.d, prev.d);
  assert.equal(fin.samples.length, 0, "取消不是一次真实测量，不记样本");

  /* 串行退路：只有 completed 序号可用 */
  const fin2 = HUNT.finishRouteRun(["p", "q", "r"], { p: { ok: true }, q: { loading: true }, r: { ok: true, summary: "旧" } }, { stopped: true, completed: 2 }, { cancelled: true });
  assert.deepEqual(fin2.results.p, { ok: true });
  assert.equal(fin2.results.q.cancelled, true);
  assert.equal(fin2.results.r.cancelled, true);
});

/* ================= ④ 版本号 1.3.14 ================= */

test("版本号：桌面 1.3.16 + 网页版 v37；package / lock / 两份 index.html / README / SYNC-RULES 一致", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.ok(fs.readFileSync(RENDERER, "utf8").includes(VH.badge));
  assert.ok(fs.readFileSync(ROOT_HTML, "utf8").includes(VH.badge));
  assert.ok(fs.readFileSync(README, "utf8").includes("v1.3.9"));
  assert.ok(fs.readFileSync(SYNC_RULES, "utf8").includes("桌面版 1.3.9"));
  /* 1.3.12：网页版升到 v33、安卓升到 1.3.0（本用例只验三者各自对齐，不锁死旧值） */
  assert.ok(fs.readFileSync(path.join(ROOT, "..", "youxuan", "index.html"), "utf8").includes("在线优选静态版 v" + VH.webVersion));
  assert.ok(fs.readFileSync(path.join(ROOT, "android-app", "android", "app", "build.gradle"), "utf8").includes('versionName "' + VH.androidVersion + '"'));
});

/* 与 v138 同款不变量断言（不锁死具体版本）：清单版本不得超前于桌面版 package.json，
   否则就是提前写了未发版的版本；发版后 release job 回写清单时本用例保持绿，不用再改测试。 */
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

test("测试清单：package.json 的 test 脚本包含 v139-hunt.test.js", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  assert.ok(pkg.scripts.test.includes("test/v139-hunt.test.js"));
});
