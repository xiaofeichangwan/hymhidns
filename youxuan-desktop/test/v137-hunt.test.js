/**
 * test/v137-hunt.test.js — 桌面版 1.3.7：路由并发 / 取消 / 顺序一致、rule C、
 * 狩猎记录表与 P0 预设、安卓应用内更新桥接、版本号与发版脚本（node:test）
 *
 * 纯逻辑直接从 tracehunt.js / netroute.js require；接线部分读交付文件做静态断言
 * （这些是“有没有接上”的问题，真 IPC / 真 traceroute 属于 Electron smoke 的活）。
 */
"use strict";

const VH = require("./version-helper");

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
const WEB_HTML = require("../config").paths.webHtml;
const ANDROID_HTML = path.join(ROOT, "android-app", "www", "index.html");
const ANDROID_JS = path.join(ROOT, "android-app", "www", "desktop.js");
const ANDROID_BRIDGE = path.join(ROOT, "android-app", "www", "youxuan-native-android.js");
const RENDERER_BRIDGE = path.join(ROOT, "renderer", "youxuan-native-android.js");
const ANDROID_JAVA = path.join(ROOT, "android-app", "android", "app", "src", "main", "java", "com", "youxuan", "optimizer", "YouxuanProbe.java");
const ANDROID_GRADLE = path.join(ROOT, "android-app", "android", "app", "build.gradle");
const ANDROID_PKG = path.join(ROOT, "android-app", "package.json");
const ANDROID_LOCK = path.join(ROOT, "android-app", "package-lock.json");
const ANDROID_PATHS = path.join(ROOT, "android-app", "android", "app", "src", "main", "res", "xml", "file_paths.xml");
const ANDROID_MANIFEST = path.join(ROOT, "android-app", "android", "app", "src", "main", "AndroidManifest.xml");
const PKG = path.join(ROOT, "package.json");
const LOCK = path.join(ROOT, "package-lock.json");
const UPDATES = path.join(ROOT, "updates.json");
const PS1 = path.join(ROOT, "..", "ci", "windows-portable-exe.ps1");
const WORKFLOW = path.join(ROOT, "..", "ci", "workflow-ci-and-build.yml");

/* ================= 1. 并发池 ================= */

test("runPool：并发上限真的生效（同时最多 4 个），结果按输入顺序返回", async () => {
  let inflight = 0;
  let peak = 0;
  const items = Array.from({ length: 12 }, (_, i) => i + 1);
  const r = await HUNT.runPool(items, async (x) => {
    inflight += 1;
    peak = Math.max(peak, inflight);
    /* 故意让前面的慢、后面的快：完成顺序与输入顺序相反 */
    await new Promise((res) => setTimeout(res, (12 - x) * 2));
    inflight -= 1;
    return x * 10;
  }, { concurrency: 4 });
  assert.equal(peak, 4, "并发峰值应为 4");
  assert.deepEqual(r.results, items.map((x) => x * 10), "结果顺序必须与输入一致");
  assert.equal(r.started, 12);
  assert.equal(r.completed, 12);
  assert.equal(r.skipped, 0);
  assert.equal(r.stopped, false);
});

test("runPool：并发 1 退化为串行，1–5 之外的值被收敛（≤0 → 默认 4，>5 → 5，>任务数 → 任务数）", async () => {
  const order = [];
  const r = await HUNT.runPool([3, 2, 1], async (x) => {
    order.push(x);
    await new Promise((res) => setTimeout(res, 5));
    return x;
  }, { concurrency: 1 });
  assert.deepEqual(order, [3, 2, 1]);
  assert.deepEqual(r.results, [3, 2, 1]);
  assert.equal(HUNT.normalizeConcurrency(0), 4);
  assert.equal(HUNT.normalizeConcurrency(-3), 4);
  assert.equal(HUNT.normalizeConcurrency("abc"), 4);
  assert.equal(HUNT.normalizeConcurrency(9), 5);
  assert.equal(HUNT.normalizeConcurrency(5, 2), 2);
  assert.equal(HUNT.normalizeConcurrency(3), 3);
});

test("runPool：取消后不再开新任务，已开跑的跑完，未开跑的位置是 undefined", async () => {
  const started = [];
  let stop = false;
  const items = Array.from({ length: 10 }, (_, i) => i + 1);
  const r = await HUNT.runPool(items, async (x) => {
    started.push(x);
    await new Promise((res) => setTimeout(res, 10));
    stop = true; /* 第一批一跑完就按「停止」 */
    return x;
  }, { concurrency: 2, shouldStop: () => stop });
  assert.equal(r.stopped, true);
  assert.equal(r.started, 2, "取消后不应再开新 trace");
  assert.deepEqual(started, [1, 2]);
  assert.equal(r.completed, 2);
  assert.equal(r.skipped, 8);
  assert.equal(r.results[0], 1);
  assert.equal(r.results[2], undefined);
});

test("runPool：worker 抛错只影响自己那一格，其余照常跑完", async () => {
  const r = await HUNT.runPool([1, 2, 3], async (x) => {
    if (x === 2) throw new Error("boom");
    return x;
  }, { concurrency: 2 });
  assert.equal(r.completed, 3);
  assert.equal(r.results[0], 1);
  assert.equal(r.results[1].__error, true);
  assert.match(r.results[1].message, /boom/);
  assert.equal(r.results[2], 3);
});

test("runPool：空列表立即返回，不起 worker", async () => {
  let called = 0;
  const r = await HUNT.runPool([], async () => { called += 1; }, { concurrency: 4 });
  assert.equal(called, 0);
  assert.deepEqual(r.results, []);
  assert.equal(r.started, 0);
});

/* ================= 2. rule C ================= */

function hop(idx, ip, extra) {
  return Object.assign({ idx, ip, private: false, ms: 10, timeout: false, asn: null, tier: null, label: "", carrier: null }, extra || {});
}

test("rule C：出境跳后连续 ≥2 跳 CN2 → hit + high", () => {
  const rc = nr.evaluateRuleC([
    hop(1, "192.168.1.1", { private: true }),
    hop(2, "219.158.1.1", { carrier: "cu", tier: "backbone", label: "169" }),
    hop(3, "59.43.16.166", { carrier: "ct", tier: "premium", label: "CN2" }),
    hop(4, "59.43.182.73", { carrier: "ct", tier: "premium", label: "CN2" }),
    hop(5, "1.2.3.4"),
  ]);
  assert.equal(rc.hit, true);
  assert.equal(rc.confidence, "high");
  assert.equal(rc.exitHop, 3);
  assert.equal(rc.consecutive, 2);
  assert.equal(rc.premiumHops.length, 2);
  assert.equal(rc.premiumHops[0].label, "CN2");
});

test("rule C：只有一跳优质段 → transit_single_hop", () => {
  const rc = nr.evaluateRuleC([
    hop(1, "219.158.1.1", { carrier: "cu", tier: "backbone", label: "169" }),
    hop(2, "1.2.3.4"),
    hop(3, "8.8.8.8", { carrier: "cm", tier: "premium", label: "CMIN2", asn: 58807 }),
  ]);
  assert.equal(rc.hit, true);
  assert.equal(rc.confidence, "transit_single_hop");
  assert.equal(rc.consecutive, 1);
});

test("rule C：优质段本身就是出境跳时算命中（出境跳参与计数）", () => {
  /* 构造：59.43 之后又回到国内 169，出境跳在 169 之后 */
  const rc = nr.evaluateRuleC([
    hop(1, "59.43.10.1", { carrier: "ct", tier: "premium", label: "CN2" }),
    hop(2, "219.158.1.1", { carrier: "cu", tier: "backbone", label: "169" }),
    hop(3, "104.16.0.1", { tier: "cdn", label: "Cloudflare", carrier: null }),
  ]);
  /* 出境跳 = 第 1 跳（59.43 不是国内普通段），所以 59.43@1 仍算；这条路径没有别的命中段 */
  assert.equal(rc.exitHop, 1);
  assert.equal(rc.hit, true);
});

test("rule C：`* * *`（超时跳）永远不算命中，也不影响出境跳位置", () => {
  const rc = nr.evaluateRuleC([
    hop(1, "219.158.1.1", { carrier: "cu", tier: "backbone", label: "169" }),
    { idx: 2, ip: null, ms: null, private: false, timeout: true, asn: null, tier: null, label: "", carrier: null },
    { idx: 3, ip: null, ms: null, private: false, timeout: true, asn: null, tier: null, label: "", carrier: null },
  ]);
  assert.equal(rc.hit, false);
  assert.equal(rc.confidence, "undetermined");
});

test("rule C：未判定跳 >40% → low_confidence（没命中时也标，因为这种「没命中」不可信）", () => {
  const hops = [
    hop(1, "219.158.1.1", { carrier: "cu", tier: "backbone", label: "169" }),
    hop(2, "1.2.3.4"),
    hop(3, "5.6.7.8"),
  ];
  const rc = nr.evaluateRuleC(hops);
  assert.equal(rc.unknownHops, 2);
  assert.equal(rc.publicHops, 3);
  assert.ok(rc.unknownRatio > 0.4);
  assert.equal(rc.confidence, "low_confidence");
  assert.match(rc.reasons.join(""), /> 40%/);
});

test("rule C：59.43.* 靠前缀兜底判 CN2（ASN 查不到也算命中）", () => {
  const hops = [
    hop(1, "219.158.1.1", { carrier: "cu", tier: "backbone", label: "169" }),
    hop(2, "202.97.1.1", { carrier: "ct", tier: "backbone", label: "163" }),
  ];
  /* 用真实的 classifyHop 把 59.43 跳补上，验证前缀兜底的结果会被 rule C 认 */
  const c = nr.classifyHop("59.43.18.1", null);
  assert.equal(c.label, "CN2");
  assert.equal(c.source, "segment");
  hops.push(hop(3, "59.43.18.1", c));
  hops.push(hop(4, "59.43.19.2", nr.classifyHop("59.43.19.2", null)));
  const rc = nr.evaluateRuleC(hops);
  assert.equal(rc.hit, true);
  assert.equal(rc.confidence, "high");
  assert.equal(rc.exitHop, 3);
});

test("rule C：整条路径都是国内普通线（169 → Cloudflare）→ 不命中、undetermined", () => {
  const rc = nr.evaluateRuleC([
    hop(1, "192.168.1.1", { private: true }),
    hop(2, "219.158.1.1", { carrier: "cu", tier: "backbone", label: "169" }),
    hop(3, "219.158.9.9", { carrier: "cu", tier: "backbone", label: "169" }),
    hop(4, "104.16.0.1", { tier: "cdn", label: "Cloudflare" }),
  ]);
  assert.equal(rc.hit, false);
  assert.equal(rc.exitHop, 4);
  assert.equal(rc.confidence, "undetermined");
});

test("traceRoute 的返回里带 ruleC（逐跳判定与汇总一起给渲染器）", async () => {
  const res = await nr.traceRoute("1.2.3.4", { method: "traceroute" }, {
    platform: "linux",
    lookups: false,
    runCommand: async () => ({
      ok: true,
      code: 0,
      stdout: "traceroute to 1.2.3.4\n 1  192.168.1.1  1.2 ms\n 2  219.158.1.1  5.0 ms\n 3  59.43.16.166  30.0 ms\n 4  59.43.182.73  31.0 ms\n",
      stderr: "",
    }),
    lookupAsn: async () => null,
  });
  assert.equal(res.ok, true);
  assert.ok(res.ruleC, "traceRoute 结果缺 ruleC");
  assert.equal(res.ruleC.hit, true);
  assert.equal(res.ruleC.confidence, "high");
});

/* ================= 3. 223.120.* 冻结 ================= */

test("223.120.* 不再按网段标 CMIN2：只有实查 AS58807 才判 CMIN2，AS58453 判 CMI", () => {
  assert.equal(nr.classifyHop("223.120.128.1", null), null, "223.120.* 没有 ASN 时不该给出线路标签");
  const byCmin2 = nr.classifyHop("223.120.128.1", { asn: 58807 });
  assert.equal(byCmin2.label, "CMIN2");
  assert.equal(byCmin2.source, "asn");
  const byCmi = nr.classifyHop("223.120.128.1", { asn: 58453 });
  assert.equal(byCmi.label, "CMI");
  const src = fs.readFileSync(path.join(ROOT, "netroute.js"), "utf8");
  assert.ok(!/re:\s*\/\^223\\\.120\\\.\/,/.test(src), "SEGMENT_RULES 里不应再有 223.120.* 的 CMIN2 映射");
  assert.ok(src.includes("223.120.0.0/16 是 CMI（AS58453）的大段"), "应留下冻结理由的注释");
});

/* ================= 4. P0 预设 ================= */

test("P0 预设：46 个 = 6 个两档重叠 + 172.64.229.0/24 的四段各 10 个", () => {
  const p = HUNT.p0Preset();
  assert.equal(p.ips.length, 46);
  assert.deepEqual(p.overlap, ["162.159.128.34", "162.159.128.41", "162.159.128.90", "162.159.128.113", "162.159.160.235", "104.18.46.111"]);
  assert.equal(p.sampled.length, 40);
  const groups = [0, 0, 0, 0];
  p.sampled.forEach((ip) => {
    assert.ok(ip.startsWith("172.64.229."), ip + " 不在 /24 内");
    const n = Number(ip.split(".")[3]);
    assert.ok(n !== 0 && n !== 255, ip + " 不该包含网络地址/广播地址");
    groups[n <= 63 ? 0 : (n <= 127 ? 1 : (n <= 191 ? 2 : 3))] += 1;
  });
  assert.deepEqual(groups, [10, 10, 10, 10], "末段四段必须各 10 个");
  assert.equal(new Set(p.ips).size, 46, "46 个 IP 不能有重复");
  assert.equal(HUNT.p0PresetText().trim().split("\n").length, 46);
});

test("P0 预设：池里已有的 /24 IP（如 meishero 那批 NRT）优先占位，总数仍是 40", () => {
  const pri = ["172.64.229.0", "172.64.229.255", "172.64.229.7", "172.64.229.200", "10.0.0.1"];
  const p = HUNT.p0Preset({ priority: pri });
  assert.equal(p.sampled.length, 40);
  assert.ok(p.sampled.indexOf("172.64.229.7") >= 0, "合法的优先 IP 应被纳入");
  assert.ok(p.sampled.indexOf("172.64.229.200") >= 0, "合法的优先 IP 应被纳入");
  assert.ok(p.sampled.indexOf("172.64.229.0") < 0, ".0 必须排除");
  assert.ok(p.sampled.indexOf("172.64.229.255") < 0, ".255 必须排除");
  assert.equal(new Set(p.sampled).size, 40);
  assert.equal(p.ips.length, 46);
});

test("P0 预设：默认就含 meishero 的 12 个 NRT（硬编码优先纳入，不靠池状态）", () => {
  const p = HUNT.p0Preset();
  HUNT.P0_PRIORITY_NRT.forEach((ip) => {
    assert.ok(p.sampled.indexOf(ip) >= 0, ip + " 应在默认抽样里");
  });
  assert.equal(p.sampled.length, 40);
  assert.equal(p.ips.length, 46);
});

test("P0 预设：优先 IP 超出每段上限时 meishero 的 12 个也不被截断", () => {
  /* 第 3 段（128–191）塞 8 个小末段优先 IP + 该段 6 个 meishero = 14 个优先，超 10 个上限 */
  const pri = ["172.64.229.128", "172.64.229.129", "172.64.229.130", "172.64.229.131",
    "172.64.229.132", "172.64.229.133", "172.64.229.134", "172.64.229.135"];
  const p = HUNT.p0Preset({ priority: pri });
  ["172.64.229.144", "172.64.229.155", "172.64.229.159",
    "172.64.229.166", "172.64.229.180", "172.64.229.191"].forEach((ip) => {
    assert.ok(p.sampled.indexOf(ip) >= 0, ip + " 是优先纳入的，不应被截断");
  });
  assert.equal(p.sampled.length, 40);
  assert.equal(p.ips.length, 46);
});

test("Top N 上限放到 100（46 个 P0 IP 一轮跑完），默认仍是 10", () => {
  assert.equal(HUNT.TOPN_MAX, 100);
  assert.equal(HUNT.normalizeTopN(0), 10);
  assert.equal(HUNT.normalizeTopN(46), 46);
  assert.equal(HUNT.normalizeTopN(100), 100);
  assert.equal(HUNT.normalizeTopN(300), 100);
  const html = fs.readFileSync(RENDERER, "utf8");
  assert.match(html, /id="yxRouteTopN" min="1" max="100"/);
  assert.match(html, /id="yxRouteConc" min="1" max="5" value="4"/);
  assert.ok(html.includes("导入并验 P0 46 条"), "P0 按钮文案应说清会直接开验");
});

/* ================= 5. 记录表 ================= */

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
    reasons: ["第 3 跳之后按出境段判定"],
  },
  lookupSkipped: 0,
  degraded: null,
};

test("记录表：字段与《狩猎方案》§3.4 对齐，59.43 前缀跳单独注明，终点延迟取最后一跳", () => {
  const rows = HUNT.buildRecordRows([{ ip: "162.159.128.34", result: SAMPLE_RESULT }], { line: "联通家宽", period: "晚高峰" });
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.ip, "162.159.128.34");
  assert.equal(r.line, "联通家宽");
  assert.equal(r.period, "晚高峰");
  assert.equal(r.hops, 5);
  assert.equal(r.exitHop, "3");
  assert.equal(r.hit, true);
  assert.match(r.premium, /59\.43\.\*前缀\(CN2\)@3/);
  assert.match(r.premium, /59\.43\.\*前缀\(CN2\)@4/);
  assert.match(r.confidence, /^high/);
  assert.equal(r.lastMs, "205.4");
  assert.equal(r.jitter, "—", "单次测量抖动无定义");
  assert.equal(r.hitCount, 1, "单次命中计数为 1");
  assert.deepEqual(HUNT.RECORD_COLUMNS.slice(0, 11), [
    "IP/前缀", "线路", "时段", "跳数", "出境跳", "优质ASN(含59.43标注)", "置信度", "终点延迟ms", "抖动", "命中次数", "备注",
  ], "前 11 列名称与顺序必须完全不变");
  assert.equal(HUNT.RECORD_COLUMNS.length, 12, "1.3.10 起末尾多一列「分时段命中」");
  assert.equal(HUNT.RECORD_COLUMNS[11], "分时段命中");
});

test("记录表：失败的追踪也出一行（不能从表里消失），备注写失败原因", () => {
  const rows = HUNT.buildRecordRows([{ ip: "1.1.1.1", result: { ok: false, error: "trace-failed" } }], { line: "电信公司", period: "深夜" });
  assert.equal(rows[0].confidence, "追踪失败");
  assert.equal(rows[0].hops, 0);
  assert.match(rows[0].note, /trace-failed/);
});

test("记录表 CSV：带 BOM、表头 12 列（前 11 列不变 + 分时段命中）、逗号引号换行都正确转义", () => {
  const rows = HUNT.buildRecordRows([
    { ip: "1.1.1.1", result: SAMPLE_RESULT },
    { ip: "2.2.2.2", result: { ok: false, error: 'bad, "quoted"' } },
  ], { line: "联通家宽", period: "晚高峰\n第二行" });
  const csv = HUNT.rowsToCsv(rows);
  assert.ok(csv.startsWith("\ufeff"), "CSV 应以 UTF-8 BOM 开头（Excel 双击不乱码）");
  const lines = csv.slice(1).trim().split("\r\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[0], "IP/前缀,线路,时段,跳数,出境跳,优质ASN(含59.43标注),置信度,终点延迟ms,抖动,命中次数,备注,分时段命中");
  assert.ok(lines[1].indexOf("162.159.128.34") === 0 || lines[1].indexOf("1.1.1.1") === 0);
  assert.match(csv, /"晚高峰\n第二行"/);
  assert.match(csv, /"失败：bad, ""quoted"""/);
});

test("记录表 Markdown：表头 + 分隔行 + 每行一条，管道符转义", () => {
  const rows = HUNT.buildRecordRows([{ ip: "1.1.1.1", result: SAMPLE_RESULT }], { line: "联通家宽", period: "晚高峰" });
  const md = HUNT.rowsToMarkdown(rows);
  const lines = md.trim().split("\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[0].startsWith("| IP/前缀 | 线路 |"));
  assert.ok(/^\|\s*---/.test(lines[1]));
  const s = HUNT.rowsToMarkdown([{ ip: "a|b", line: "", period: "", hops: 0, exitHop: "—", premium: "无", confidence: "x", lastMs: "", note: "" }]);
  assert.ok(s.indexOf("a\\|b") >= 0, "管道符必须转义");
});

test("记录表：文件名带线路 / 时段 / 时间戳，去掉非法字符", () => {
  const name = HUNT.recordFileName({ line: "联通家宽", period: "晚高峰" }, new Date(2026, 11, 5, 20, 15));
  assert.equal(name, "youxuan-狩猎记录-联通家宽-晚高峰-20261205-2015.csv");
});

test("记录表统计：命中 / high / 失败分开数", () => {
  const rows = HUNT.buildRecordRows([
    { ip: "1.1.1.1", result: SAMPLE_RESULT },
    { ip: "2.2.2.2", result: { ok: false, error: "x" } },
  ], {});
  const s = HUNT.summarizeRows(rows);
  assert.deepEqual(s, { total: 2, hit: 1, high: 1, failed: 1 });
});

/* ================= 6. 接线：并发 / 停止 / 导出 / 预设 ================= */

test("接线：desktop.js 用 runPool 跑并发、有停止开关、顺序在开跑前固定、取消的标「未验」", () => {
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("H.runPool(list, runOne, {"), "traceTop 没用并发池");
  assert.ok(d.includes("var routeCancel = false;"));
  assert.ok(d.includes("shouldStop: function () { return routeCancel; }"));
  assert.ok(d.includes('id="yxRouteStopBtn"') || fs.readFileSync(RENDERER, "utf8").includes('id="yxRouteStopBtn"'));
  assert.ok(d.includes("routeOrder = list.map(function (item) { return item.ip; });"), "展示顺序应固定成保持名单顺序");
  assert.ok(d.includes('{ ok: false, error: "cancelled", cancelled: true }'));
  assert.ok(d.includes("未验（已停止）"));
  /* 没有 tracehunt.js 时还能退回串行，不能因为少个文件就不能验 */
  assert.ok(d.includes("没加载 tracehunt.js"), "应保留串行兜底");
  assert.ok(d.includes("importP0Preset"));
  /* 导入不只是进候选池：直接开验这 46 条，不依赖先跑一次优选、也不会被 Top N 抽走 */
  assert.ok(d.includes("traceList(preset.ips)"), "导入后应直接验这 46 条");
  assert.ok(d.includes("function traceList(ips)"));
  assert.ok(d.includes("exportHuntCsv"));
  assert.ok(d.includes("exportHuntMarkdown"));
  assert.ok(d.includes("addToPool(entries, \"hunt-p0\")"));
});

test("接线：tracehunt.js 先于 desktop.js 加载，两份副本逐字节一致", () => {
  const html = fs.readFileSync(RENDERER, "utf8");
  const hIdx = html.indexOf('<script src="./tracehunt.js"></script>');
  const dIdx = html.indexOf('<script src="./desktop.js"></script>');
  assert.ok(hIdx > 0 && dIdx > hIdx, "tracehunt.js 必须在 desktop.js 之前加载");
  assert.equal(fs.readFileSync(HUNT_JS, "utf8"), fs.readFileSync(HUNT_RENDERER_JS, "utf8"));
  assert.equal(fs.readFileSync(RENDERER, "utf8"), fs.readFileSync(ROOT_HTML, "utf8"));
  assert.equal(fs.readFileSync(DESKTOP_JS, "utf8"), fs.readFileSync(RENDERER_JS, "utf8"));
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  assert.ok(pkg.build.files.indexOf("tracehunt.js") >= 0, "打包清单缺 tracehunt.js（打出来的 exe 会没有并发/记录表）");
  assert.ok(pkg.scripts.test.includes("test/v137-hunt.test.js"));
});

test("接线：网页版 / 安卓都不带狩猎面板与 tracehunt", () => {
  const web = fs.readFileSync(WEB_HTML, "utf8");
  assert.ok(!web.includes("tracehunt.js"), "网页版不该加载狩猎辅助");
  assert.ok(!web.includes("yxHuntPresetBtn"), "网页版不该有 P0 导入按钮");
  const a = fs.readFileSync(ANDROID_HTML, "utf8");
  const aj = fs.readFileSync(ANDROID_JS, "utf8");
  assert.ok(!a.includes("tracehunt.js"));
  assert.ok(!a.includes("yxRouteBar"));
  assert.ok(!a.includes("yxHuntCsvBtn"));
  assert.ok(!aj.includes("runPool"));
});

/* ================= 7. 安卓应用内更新桥接 ================= */

test("安卓桥接：唯一一份 renderer 桥接就暴露 checkUpdate / downloadUpdate，www 副本跟着同步", () => {
  const b = fs.readFileSync(RENDERER_BRIDGE, "utf8");
  assert.ok(b.includes("checkUpdate: function (manifestUrl)"), "桥接没暴露 checkUpdate");
  assert.ok(b.includes("downloadUpdate: function (opts)"), "桥接没暴露 downloadUpdate");
  assert.ok(b.includes("Native.checkUpdate({ manifestUrl: manifestUrl || '' })"));
  assert.ok(b.includes("Native.downloadUpdate({"));
  const www = fs.readFileSync(ANDROID_BRIDGE, "utf8");
  assert.equal(www, b, "www 里的桥接必须与 renderer 的完全一致");
  /* 死代码副本已删：只剩这一份 */
  assert.ok(!fs.existsSync(path.join(ROOT, "android-app", "src", "youxuan-native-android.js")),
    "android-app/src 下的重复桥接应已删除");
});

test("安卓原生插件：checkUpdate 拉清单比版本、downloadUpdate 验 SHA256 后才开系统安装器", () => {
  const java = fs.readFileSync(ANDROID_JAVA, "utf8");
  assert.match(java, /@PluginMethod\s+public void checkUpdate\(PluginCall call\)/);
  assert.match(java, /@PluginMethod\s+public void downloadUpdate\(PluginCall call\)/);
  assert.ok(java.includes('optJSONObject("android")'), "checkUpdate 应读清单的 android 条目");
  assert.ok(java.includes("compareVersions(latest, current)"));
  assert.ok(java.includes("sha256-mismatch"));
  assert.ok(java.includes("Intent.ACTION_VIEW"), "校验通过后应打开系统安装器");
  assert.ok(!/Runtime\.getRuntime\(\)\.exec\(\s*"pm install/.test(java), "不得静默安装");
  const manifest = fs.readFileSync(ANDROID_MANIFEST, "utf8");
  assert.ok(manifest.includes("android.permission.REQUEST_INSTALL_PACKAGES"), "缺安装未知来源应用权限");
  const paths = fs.readFileSync(ANDROID_PATHS, "utf8");
  assert.ok(paths.includes("<external-files-path"), "缺 external-files-path，getUriForFile 会抛异常");
});

test("安卓版本：1.3.4 / versionCode 8（build.gradle、package.json、package-lock.json 三处；1.3.16 追平桌面）", () => {
  const gradle = fs.readFileSync(ANDROID_GRADLE, "utf8");
  assert.match(gradle, new RegExp("versionCode " + VH.androidVersionCode));
  assert.ok(gradle.includes('versionName "' + VH.androidVersion + '"'));
  const pkg = JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8"));
  assert.equal(pkg.version, VH.androidVersion);
  const lock = JSON.parse(fs.readFileSync(ANDROID_LOCK, "utf8"));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
});

test("updates.json：android 条目只指已发版资产（不提前写未发版版本）", () => {
  const m = JSON.parse(fs.readFileSync(UPDATES, "utf8"));
  const pkg = JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8"));
  /* 1.3.6 定下的发版纪律：清单只能写已发版版本，否则线上用户会被提示下载一个 404 的资产。
     1.3.14：不再写死 1.2.0（1.3.1 发版后那条断言会变红），改断言不变量。 */
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  assert.ok(cmp(m.android.version, pkg.version) <= 0, "清单 android.version 不能超前于 android-app/package.json");
  assert.ok(m.android.downloadUrl.match(new RegExp("youxuan-android-" + m.android.version.replace(/\./g,"\\.") + "-(?:release|debug)\\.apk$")), "下载地址应与版本号一致");
  assert.ok(!/应用内检查更新（每天最多一次/.test(m.android.releaseNotes), "旧文案把没接上的功能说成有");
  /* 1.3.18 发版时清单 android.releaseNotes 换成了 1.3.6 的用户版口径
     （「应用内检查更新只查不下载，下载完校验 SHA256…」），原来写死的
     「1.2.0 起应用内检查更新与下载可用」已经下线。写死某一句文案每轮发版都会红，
     改成断言文案讲的是真实行为（与 checkUpdate/downloadUpdate 的实际能力一致），
     文案改口径时同步改这两条。 */
  assert.ok(typeof m.android.releaseNotes === "string" && m.android.releaseNotes.trim().length > 0, "releaseNotes 不能为空");
  assert.ok(m.android.releaseNotes.includes(m.android.version), "releaseNotes 应标明本条目版本号");
  assert.ok(/只查不下载/.test(m.android.releaseNotes), "应写清检查更新只查不下载（实际行为）");
  assert.ok(/SHA256/.test(m.android.releaseNotes), "应写清下载后校验 SHA256（实际行为）");
  assert.ok(m._note.includes("1.3.7"), "_note 应说明 1.3.7 状态");
});

/* ================= 8. 版本号与发版链路 ================= */

test("版本号：桌面 1.3.13 + 网页版 v34，徽标与 package / lock 一致", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  for (const p of [RENDERER, ROOT_HTML]) {
    assert.ok(fs.readFileSync(p, "utf8").includes(VH.badge), p + " 徽标未升");
  }
  const web = fs.readFileSync(WEB_HTML, "utf8");
  assert.ok(web.includes(VH.webTitle), "网页版标题未升 v32");
  assert.ok(web.includes(VH.webBadgeSpan), "网页版徽标未升 v32");
});

test("Windows 打包脚本：按确切文件名取 exe，不再 Select-Object -First 1", () => {
  const ps = fs.readFileSync(PS1, "utf8");
  assert.ok(!ps.includes("| Select-Object -First 1"), "不应再取第一个 exe");
  assert.ok(ps.includes('$expectedName = "$productName $version.exe"'));
  assert.ok(ps.includes("Test-Path -LiteralPath $expected"));
});

test("工作流正本：setup-java 升到 v6，头部是「通用 + 当前版本」口径", () => {
  const y = fs.readFileSync(WORKFLOW, "utf8");
  assert.ok(y.includes("actions/setup-java@v6"));
  assert.ok(!y.includes("actions/setup-java@v4"));
  const desktop = JSON.parse(fs.readFileSync(PKG, "utf8")).version;
  const webM = fs.readFileSync(WEB_HTML, "utf8").match(/<title>在线优选静态版 v(\d+)<\/title>/);
  assert.ok(webM, "网页标题未找到版本号");
  const android = fs.readFileSync(ANDROID_GRADLE, "utf8").match(/versionName "([\d.]+)"/)[1];
  assert.ok(y.includes("当前口径：" + desktop + "（网页版 v" + webM[1] + " / 安卓 " + android + "）"), "头部应写明当前口径（桌面/网页/安卓三端联动，不锁死版本号）");
  assert.ok(y.includes("推 v* 标签前"), "头部要写清发版前覆盖要求");
  assert.ok(!y.includes("1.3.7 起正本与仓库里生效的那份暂时不一致"), "不该再留 1.3.7 的过时措辞");
  assert.ok(!y.includes("1.3.8 起：正本与仓库里生效的那份重新出现差异"), "不该再留 1.3.8 的过时措辞");
  assert.match(y, /needs: \[test, android, windows\]/);
});

test("仓库里不再有真私钥：key.pem / cert.pem 已删，测试改用 openssl 临时生成", () => {
  assert.ok(!fs.existsSync(path.join(ROOT, "test", "fixtures", "key.pem")));
  assert.ok(!fs.existsSync(path.join(ROOT, "test", "fixtures", "cert.pem")));
  assert.ok(fs.existsSync(path.join(ROOT, "test", "fixtures", "tls.js")));
  for (const f of ["probe.test.js", "v26v27-sync.test.js", "ws-probe.test.js"]) {
    const s = fs.readFileSync(path.join(ROOT, "test", f), "utf8");
    assert.ok(s.includes('require("./fixtures/tls").selfSignedPair()'), f + " 没用运行时证书");
    assert.ok(!s.includes('"key.pem"'), f + " 还在读 key.pem");
  }
  /* 1.3.8：私钥扫描改成递归全仓（以前只看 test / renderer / 根目录的一层，
     子目录里的 test/fixtures、android-app 等会漏）。跳过依赖/构建产物/版本库。 */
  const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "out", "build", ".gradle", ".cache", "www"]);
  const SCAN_EXT = /\.(pem|key|js|json|md|java|html|yml|yaml|py|sh|ps1|txt)$/;
  const offenders = [];
  const marker = "BEGIN PRIVATE" + " KEY";
  const walk = (dir, depth) => {
    if (depth > 8) return;
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const name of names) {
      if (SKIP_DIRS.has(name)) continue;
      const p = path.join(dir, name);
      let st;
      try { st = fs.statSync(p); } catch (e) { continue; }
      if (st.isDirectory()) { walk(p, depth + 1); continue; }
      if (!SCAN_EXT.test(name)) continue;
      let text;
      try { text = fs.readFileSync(p, "utf8"); } catch (e) { continue; }
      if (text.indexOf(marker) >= 0) offenders.push(path.relative(ROOT, p));
    }
  };
  walk(path.join(ROOT, ".."), 0); /* 仓库根（ci/、youxuan/、.github/ 一并扫） */
  assert.deepEqual(offenders, [], "这些文件里还有私钥标记：" + offenders.join(", "));
});
