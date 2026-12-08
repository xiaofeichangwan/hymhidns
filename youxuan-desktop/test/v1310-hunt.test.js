/**
 * test/v1310-hunt.test.js — 1.3.10：终点延迟严格校验（止住手机流量数据污染）、
 * TCP 路由追踪模式（nexttrace --tcp，不静默降级）、CSV 第 12 列 by_slot、
 * 1.3.9 终审 P3 D2/D3/D4/D5 收尾、版本 1.3.10（node:test，全离线）
 *
 * 依据：handoff「开发 1.3.10：终点校验、TCP 路由、by_slot 列与 P3 收尾」。
 * tracehunt / netroute 都是可 require 的纯函数，命令执行与在线查询全部注入假实现。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const HUNT = require("../tracehunt");
const NR = require("../netroute");

const RENDERER = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML = path.join(ROOT, "index.html");
const DESKTOP_JS = path.join(ROOT, "desktop.js");
const RENDERER_JS = path.join(ROOT, "renderer", "desktop.js");
const HUNT_JS = path.join(ROOT, "tracehunt.js");
const HUNT_RENDERER_JS = path.join(ROOT, "renderer", "tracehunt.js");
const NETROUTE_JS = path.join(ROOT, "netroute.js");
const PKG = path.join(ROOT, "package.json");
const LOCK = path.join(ROOT, "package-lock.json");
const README = path.join(ROOT, "README.md");
const SYNC_RULES = path.join(ROOT, "SYNC-RULES.md");
const WORKFLOW_MIRROR = path.join(ROOT, "..", "ci", "workflow-ci-and-build.yml");

const TARGET = "162.159.128.34";
const LINE = "手机流量电信";
const PERIOD = "晚高峰";

/* 手机流量上最常见的结果：热点网关 2ms、中途 35ms 都回应，目标自己一声不响。 */
const NO_REPLY_RESULT = {
  ok: true,
  target: TARGET,
  method: "tracert",
  protocol: "icmp",
  hops: [
    { idx: 1, ip: "192.168.43.1", ms: 2, private: true },
    { idx: 2, ip: "10.20.30.1", ms: 8, private: true },
    { idx: 3, ip: "219.158.1.1", ms: 35, carrier: "cu", tier: "backbone", label: "169" },
    { idx: 4, ip: null, ms: null, timeout: true },
  ],
  ruleC: null,
  lookupSkipped: 0,
  degraded: null,
};

const REACHED_RESULT = {
  ok: true,
  target: TARGET,
  method: "tracert",
  protocol: "icmp",
  hops: NO_REPLY_RESULT.hops.concat([
    { idx: 5, ip: TARGET, ms: 205.4, tier: "cdn", label: "Cloudflare" },
  ]),
  ruleC: null,
  lookupSkipped: 0,
  degraded: null,
};

function mkSample(o) {
  return Object.assign({
    ip: TARGET,
    line: LINE,
    period: PERIOD,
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

/** 按 CSV 规则拆一行（尊重双引号里的逗号），用来验第 12 列的 JSON */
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

/* ================= ① 终点延迟：只认目标 IP 自己那一跳 ================= */

test("lastHopMs：目标不回应时返回 null，网关 2ms / 中途 35ms 绝不能顶替", () => {
  assert.equal(HUNT.lastHopMs(NO_REPLY_RESULT.hops, TARGET), null);
  /* 不传目标（旧调用方）也必须严格：没有可比对的 IP 就不给值，不能退化成“最后一个数字” */
  assert.equal(HUNT.lastHopMs(NO_REPLY_RESULT.hops), null);
  assert.equal(HUNT.targetHop(NO_REPLY_RESULT.hops, TARGET), null);
  assert.equal(HUNT.lastHopMs(REACHED_RESULT.hops, TARGET), 205.4);
  assert.equal(HUNT.targetHop(REACHED_RESULT.hops, TARGET).idx, 5);
  /* 目标 IP 在路径里但这一跳超时（ms 为空）→ 仍算没到 */
  assert.equal(HUNT.lastHopMs([{ idx: 4, ip: TARGET, ms: null, timeout: true }], TARGET), null);
  /* 别的 IP 的毫秒数再多也不认 */
  assert.equal(HUNT.lastHopMs([{ idx: 1, ip: "192.168.43.1", ms: 2 }, { idx: 2, ip: "1.1.1.1", ms: 35 }], TARGET), null);
});

test("recordRow：未达终点时终点延迟是「—」、备注写未达终点，不是 2ms / 35ms", () => {
  const row = HUNT.recordRow(TARGET, NO_REPLY_RESULT, { line: LINE, period: PERIOD });
  assert.equal(row.lastMs, "—");
  assert.match(row.note, /未达终点/);
  assert.notEqual(row.lastMs, "2");
  assert.notEqual(row.lastMs, "35");
  /* 中间跳的路由分析还在：跳数、出境跳、置信度不受影响 */
  assert.equal(row.hops, 4);
  assert.equal(row.exitHop, "—");

  const ok = HUNT.recordRow(TARGET, REACHED_RESULT, { line: LINE, period: PERIOD });
  assert.equal(ok.lastMs, "205.4");
  assert.ok(!/未达终点/.test(ok.note));
  /* 1.3.12（P3-1）：reachedTarget 无人读取，已从 recordRow 删掉；是否到达终点只用 lastMs 判 */
  assert.equal("reachedTarget" in row, false);
  assert.equal("reachedTarget" in ok, false);
});

test("sampleFromResult / 聚合：未达终点的样本不进 latencies，不污染抖动计算", () => {
  const bad = HUNT.sampleFromResult(TARGET, NO_REPLY_RESULT, { line: LINE, period: PERIOD });
  assert.equal(bad.lastMs, null, "样本必须是 null，不能是 2 / 35");
  assert.equal(bad.hit, false);
  assert.match(bad.note, /未达终点/);
  const good = HUNT.sampleFromResult(TARGET, REACHED_RESULT, { line: LINE, period: PERIOD });

  const agg = HUNT.aggregateSamples([bad, bad, good]);
  const t = agg.triples[HUNT.huntKey(TARGET, LINE, PERIOD)];
  assert.deepEqual(t.latencies, [205.4], "只有到达目标的那个样本进窗口");
  assert.equal(t.sampleCount, 1);
  assert.equal(t.rounds, 3, "测量次数仍是 3");
  assert.equal(t.jitter, "—", "窗口内 1 个值，抖动无定义（而不是被 2/35 算出个假抖动）");

  const onlyBad = HUNT.aggregateSamples([bad, bad]);
  const tb = onlyBad.triples[HUNT.huntKey(TARGET, LINE, PERIOD)];
  assert.deepEqual(tb.latencies, []);
  assert.equal(tb.jitter, "—");

  /* 记录表（从持久化样本还原）同样显示「—」 */
  const rows = HUNT.rowsFromSamples([bad]);
  assert.equal(rows[0].lastMs, "—");
  assert.equal(rows[0].jitter, "—");
  assert.match(rows[0].note, /未达终点/);

  /* CSV：终点延迟列是「—」，不是网关的 2 */
  const csv = HUNT.rowsToCsv(rows).slice(1).trim().split("\r\n");
  const cells = csv[1].split(",");
  assert.equal(cells[7], "—");
  assert.equal(cells[11], "{}", "没命中过 by_slot 是空对象");
});

test("未达终点的失败样本与真失败样本都不占抖动窗口名额", () => {
  const bad = HUNT.sampleFromResult(TARGET, NO_REPLY_RESULT, { line: LINE, period: PERIOD });
  const fail = HUNT.sampleFromResult(TARGET, { ok: false, error: "trace-failed" }, { line: LINE, period: PERIOD });
  const good = HUNT.sampleFromResult(TARGET, REACHED_RESULT, { line: LINE, period: PERIOD });
  const t = HUNT.aggregateSamples([bad, fail, good, mkSample({ lastMs: 210.4 })]).triples[HUNT.huntKey(TARGET, LINE, PERIOD)];
  assert.deepEqual(t.latencies, [205.4, 210.4]);
  assert.equal(t.jitter, HUNT.jitterText([205.4, 210.4]));
});

/* ================= ② CSV 第 12 列 by_slot ================= */

test("RECORD_COLUMNS：前 11 列名称与顺序完全不变，第 12 列是分时段命中", () => {
  assert.equal(HUNT.RECORD_COLUMNS.length, 12);
  assert.deepEqual(HUNT.RECORD_COLUMNS.slice(0, 11), [
    "IP/前缀", "线路", "时段", "跳数", "出境跳", "优质ASN(含59.43标注)", "置信度", "终点延迟ms", "抖动", "命中次数", "备注",
  ]);
  assert.equal(HUNT.RECORD_COLUMNS[11], "分时段命中");
});

test("by_slot 列：紧凑 JSON、可区分 A/B 碰撞样本，导出后不用解析备注", () => {
  /* A：晚高峰 2 命中 + 深夜 1 未命中 */
  const A = HUNT.rowsFromSamples([
    mkSample({ period: "晚高峰", hit: true }),
    mkSample({ period: "晚高峰", hit: true }),
    mkSample({ period: "深夜", hit: false }),
  ]);
  /* B：晚高峰 1 命中 1 未命中 + 深夜 1 命中 */
  const B = HUNT.rowsFromSamples([
    mkSample({ period: "晚高峰", hit: true }),
    mkSample({ period: "晚高峰", hit: false }),
    mkSample({ period: "深夜", hit: true }),
  ]);

  assert.equal(HUNT.bySlotCell(A[0]), '{"晚高峰":2}');
  assert.equal(HUNT.bySlotCell(B[0]), '{"晚高峰":1,"深夜":1}');
  assert.notEqual(HUNT.bySlotCell(A[0]), HUNT.bySlotCell(B[0]), "A/B 的第 12 列必须不同");

  /* 导出的 CSV 第 12 列（CSV 引号转义后）能还原成同一个 JSON */
  const lineA = HUNT.rowsToCsv(A).slice(1).trim().split("\r\n")[1];
  const cellsA = splitCsvLine(lineA);
  assert.equal(cellsA.length, 12);
  assert.deepEqual(JSON.parse(cellsA[11]), { 晚高峰: 2 });
  /* B 的 by_slot 解析出来有 2 个时段，正好能算 crossSlotHit */
  const lineB = HUNT.rowsToCsv(B).slice(1).trim().split("\r\n")[1];
  const byB = JSON.parse(splitCsvLine(lineB)[11]);
  assert.deepEqual(byB, { 晚高峰: 1, 深夜: 1 });
  assert.equal(Object.keys(byB).length >= 2 && HUNT.isCrossSlotHit({ total: 2, by_slot: byB }), true);

  /* 没有命中：{} */
  assert.equal(HUNT.bySlotCell(HUNT.recordRow(TARGET, NO_REPLY_RESULT, { line: LINE, period: PERIOD })), "{}");
});

/* ================= ③ TCP 路由追踪（netroute） ================= */

const NEXTTRACE_JSON = JSON.stringify({
  Hops: [
    [{ Success: true, Address: { IP: "192.168.1.1" }, TTL: 1, RTT: 1234567, Geo: null }],
    [{ Success: true, Address: { IP: "219.158.1.1" }, TTL: 2, RTT: 5000000, Geo: { asnumber: "AS4837", owner: "China Unicom" } }],
    [{ Success: true, Address: { IP: "1.1.1.1" }, TTL: 3, RTT: 40200000, Geo: { asnumber: "AS13335", owner: "Cloudflare" } }],
  ],
  TraceMapUrl: "",
});

function makeDeps(o) {
  const opt = o || {};
  const calls = { run: [] };
  const deps = {
    platform: opt.platform || "linux",
    hasNexttrace: opt.hasNexttrace === undefined ? false : opt.hasNexttrace,
    runCommand: async (cmd, args) => {
      calls.run.push({ cmd, args });
      if (opt.runCommand) return opt.runCommand(cmd, args);
      return { ok: true, code: 0, error: null, stdout: NEXTTRACE_JSON, stderr: "" };
    },
    lookupAsn: async () => null,
  };
  return { deps, calls };
}

test("buildNexttraceArgs：ICMP 保持旧参数；TCP 带 --tcp -p 443，端口收敛", () => {
  assert.deepEqual(NR.buildNexttraceArgs(18, "1.1.1.1", "icmp"), ["--json", "-m", "18", "1.1.1.1"]);
  assert.deepEqual(NR.buildNexttraceArgs(18, "1.1.1.1", "auto"), ["--json", "-m", "18", "1.1.1.1"]);
  assert.deepEqual(NR.buildNexttraceArgs(18, "1.1.1.1", "tcp"), ["--json", "--tcp", "-p", "443", "-m", "18", "1.1.1.1"]);
  assert.deepEqual(NR.buildNexttraceArgs(9, "1.1.1.1", "tcp", 8443), ["--json", "--tcp", "-p", "8443", "-m", "9", "1.1.1.1"]);
  assert.deepEqual(NR.buildNexttraceArgs(18, "1.1.1.1", "tcp", 99999), ["--json", "--tcp", "-p", "443", "-m", "18", "1.1.1.1"]);
  assert.equal(NR.normalizeProtocol("TCP"), "tcp");
  assert.equal(NR.normalizeProtocol("auto"), "icmp");
  assert.equal(NR.normalizeProtocol(""), "icmp");
});

test("traceRoute TCP：有 nexttrace 时调 --json --tcp -p 443 -m 18，结果标 protocol:tcp", async () => {
  const { deps, calls } = makeDeps({ hasNexttrace: { bin: "/usr/local/bin/nexttrace" } });
  const r = await NR.traceRoute("1.1.1.1", { protocol: "tcp" }, deps);
  assert.equal(r.ok, true);
  assert.equal(r.method, "nexttrace");
  assert.equal(r.protocol, "tcp");
  assert.equal(r.forward, true);
  assert.equal(calls.run.length, 1);
  assert.equal(calls.run[0].cmd, "/usr/local/bin/nexttrace");
  assert.deepEqual(calls.run[0].args, ["--json", "--tcp", "-p", "443", "-m", "18", "1.1.1.1"]);
  assert.equal(r.hops[r.hops.length - 1].ip, "1.1.1.1");
});

test("traceRoute TCP：没装 nexttrace 必须报 tcp-needs-nexttrace，不跑追踪命令（绝不降级 ICMP）", async () => {
  const { deps, calls } = makeDeps({ platform: "win32", hasNexttrace: false });
  const r = await NR.traceRoute("1.1.1.1", { protocol: "tcp" }, deps);
  assert.equal(r.ok, false);
  assert.equal(r.error, "tcp-needs-nexttrace");
  assert.equal(r.protocol, "tcp");
  assert.match(r.message, /nexttrace/);
  assert.match(r.message, /winget install nxtrace\.nexttrace/);
  assert.equal(calls.run.length, 0, "不能去跑 tracert / traceroute");
  assert.ok(!calls.run.some((c) => c.cmd === "tracert" || c.cmd === "traceroute"));
});

/* 1.3.12 P2-1：走生产路径（不注入 hasNexttrace），确认选 TCP 且本机没装 nexttrace 时
   绝不会去跑任何追踪命令：没有 --json，没有 tracert / traceroute，也不降级 ICMP。
   真实的「找 nexttrace」是逐个候选路径跑 `<bin> --version`，这里让它全部 ENOENT。 */
test("P2-1 生产路径：不注入 hasNexttrace 且未装 nexttrace，选 TCP 时零追踪命令、不降级 ICMP", async () => {
  NR.resetCaches();
  const calls = [];
  const deps = {
    platform: "linux",
    runCommand: async (cmd, args) => {
      calls.push({ cmd, args });
      return { ok: false, code: -1, error: "ENOENT", stdout: "", stderr: "" };
    },
    lookupAsn: async () => null,
  };
  const r = await NR.traceRoute("1.1.1.1", { protocol: "tcp" }, deps);
  assert.equal(r.ok, false, "没 nexttrace 就不能假装验完");
  assert.equal(r.error, "tcp-needs-nexttrace");
  assert.equal(r.protocol, "tcp", "返回的仍是 tcp，不是悄悄降级后的 icmp");
  assert.equal(r.method, "nexttrace");
  /* 生产路径确实去探过 nexttrace（只允许 --version） */
  assert.ok(calls.length >= 1, "应至少探测一次 nexttrace 是否存在");
  assert.deepEqual(calls.filter((c) => !(c.args.length === 1 && c.args[0] === "--version")), [],
    "除 --version 探测外不应执行任何命令：" + JSON.stringify(calls));
  /* 逐项把「追踪命令」封死 */
  assert.ok(!calls.some((c) => c.args.indexOf("--json") >= 0), "不应出现 --json 追踪调用");
  assert.ok(!calls.some((c) => c.args.indexOf("--tcp") >= 0), "不应出现 --tcp 追踪调用");
  assert.ok(!calls.some((c) => /(^|[\\/])tracert(\.exe)?$/i.test(c.cmd)), "不应调用 tracert");
  assert.ok(!calls.some((c) => /(^|[\\/])traceroute$/i.test(c.cmd)), "不应调用 traceroute");
  NR.resetCaches();
});

test("traceRoute TCP：显式指定系统工具也按「需要 nexttrace」拒绝", async () => {
  const { deps, calls } = makeDeps({ hasNexttrace: { bin: "nexttrace" } });
  const r = await NR.traceRoute("1.1.1.1", { protocol: "tcp", method: "tracert" }, deps);
  assert.equal(r.ok, false);
  assert.equal(r.error, "tcp-needs-nexttrace");
  assert.equal(calls.run.length, 0);
});

test("traceRoute TCP：nexttrace 输出解析不了时报 tcp-no-output，不回退系统工具", async () => {
  const { deps, calls } = makeDeps({
    hasNexttrace: { bin: "nexttrace" },
    runCommand: async () => ({ ok: true, code: 0, error: null, stdout: "garbage", stderr: "" }),
  });
  const r = await NR.traceRoute("1.1.1.1", { protocol: "tcp" }, deps);
  assert.equal(r.ok, false);
  assert.equal(r.error, "tcp-no-output");
  assert.equal(r.protocol, "tcp");
  assert.equal(calls.run.length, 1, "只跑了 nexttrace，没有偷偷再跑 traceroute");
  assert.equal(calls.run[0].args[1], "--tcp");
});

test("traceRoute ICMP（默认 / auto）：行为与 1.3.9 一致，结果带 protocol:icmp", async () => {
  const { deps, calls } = makeDeps({ hasNexttrace: { bin: "nexttrace" } });
  const r = await NR.traceRoute("1.1.1.1", {}, deps);
  assert.equal(r.ok, true);
  assert.equal(r.protocol, "icmp");
  assert.deepEqual(calls.run[0].args, ["--json", "-m", "18", "1.1.1.1"]);

  const sys = makeDeps({
    runCommand: async () => ({ ok: true, code: 0, error: null, stdout: " 1  192.168.1.1  1.2 ms\n 2  1.1.1.1  40.2 ms\n", stderr: "" }),
  });
  const r2 = await NR.traceRoute("1.1.1.1", { protocol: "auto" }, sys.deps);
  assert.equal(r2.protocol, "icmp");
  assert.equal(r2.method, "traceroute");
});

/* ================= ④ finishRouteRun：P3 D2 / D3 ================= */

test("D2：上一轮验完的 IP 这轮抛错 → 必须显示这轮的追踪失败并记样本（不能被旧成功结果盖掉）", () => {
  const prev = { a: { ok: true, summary: "上一轮的成功结果" } };
  const res = { results: [{ __error: true, message: "boom" }], started: 1, completed: 1, stopped: false };
  const fin = HUNT.finishRouteRun(["a"], prev, res, { cancelled: false });
  assert.equal(fin.results.a.ok, false);
  assert.equal(fin.results.a.error, "trace-exception:boom");
  assert.notEqual(fin.results.a.summary, "上一轮的成功结果");
  assert.equal(fin.samples.length, 1, "失败也要回一条样本");
  assert.equal(fin.samples[0].ip, "a");
});

test("D3：条目还停在 loading，但 jobRes 里已是正常结果 → 直接采用，不能标成取消", () => {
  const prev = { a: { loading: true }, b: { loading: true } };
  const good = { ok: true, target: "a", hops: [{ idx: 1, ip: "1.1.1.1", ms: 9 }], ruleC: null };
  const res = { results: [good, { ok: false, error: "trace-failed" }], started: 2, completed: 2, stopped: false };
  const fin = HUNT.finishRouteRun(["a", "b"], prev, res, { cancelled: false });
  assert.deepEqual(fin.results.a, good, "正常结果要写回面板");
  assert.equal(fin.results.a.cancelled, undefined);
  assert.equal(fin.results.b.error, "trace-failed", "正常失败结果也直接采用");
  assert.equal(fin.samples.length, 0);
});

/* ================= ⑤ 接线：UI / desktop.js / 同步副本 ================= */

test("接线：探测选择（ICMP / TCP）同时接进单 IP 与批量验路由，错误文案说清不降级", () => {
  const html = fs.readFileSync(RENDERER, "utf8");
  assert.ok(html.includes('id="yxRouteProto"'), "面板缺探测协议选择");
  assert.ok(html.includes('value="icmp" selected'), "默认必须是 ICMP");
  assert.ok(html.includes('value="tcp"'), "缺 TCP 选项");
  assert.ok(html.includes("TCP（需 nexttrace，绕过手机流量过滤）"));
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("function routeProtocol()"), "desktop.js 应集中读取协议");
  assert.ok(d.includes('protocol: routeProtocol()'), "routeRequest 必须把协议传下去（单 IP 与批量共用）");
  assert.ok(d.includes('val("yxRouteProto")'), "选择控件的值要读得到");
  assert.ok(d.includes("tcp-needs-nexttrace"), "错误码要有中文说明");
  assert.ok(d.includes("tcp-no-output"));
  assert.ok(d.includes("没有降级成 ICMP"), "必须明确告诉用户没有偷偷降级");
  /* 两份副本 byte-identical */
  assert.equal(d, fs.readFileSync(RENDERER_JS, "utf8"));
  assert.equal(fs.readFileSync(HUNT_JS, "utf8"), fs.readFileSync(HUNT_RENDERER_JS, "utf8"));
  assert.equal(html, fs.readFileSync(ROOT_HTML, "utf8"));
});

test("D4：desktop.js 无 tracehunt 兜底分支取消时按 completed 清旧 loading / 旧值", () => {
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("var doneN = (res && typeof res.completed === \"number\")"), "兜底分支要用 completed 序号");
  assert.ok(d.includes("if (routeCancel && i >= doneN)"), "取消时没跑到的条目必须清掉，连旧值一起");
  assert.ok(!/if \(rr && !rr\.loading\) return;\n\s*routeResults\[ip\] = \{ ok: false, error: "cancelled"/.test(d), "旧的 !loading 早返回不能再留");
});

test("面板表格：12 列，第 12 列表头是「分时段命中」，空表 colspan 12", () => {
  const html = fs.readFileSync(RENDERER, "utf8");
  assert.ok(html.includes("<th>分时段命中</th>"));
  assert.ok((html.match(/<th>/g) || []).length >= 12);
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("H.bySlotCell(r)"), "面板要渲染第 12 列");
  assert.ok(d.includes('colspan="12"'));
});

test("D5：ci/workflow-ci-and-build.yml 头部是「通用 + 当前版本」口径，发版前覆盖要求写明", () => {
  const w = fs.readFileSync(WORKFLOW_MIRROR, "utf8");
  const desktop = JSON.parse(fs.readFileSync(PKG, "utf8")).version;
  const webM = fs.readFileSync(path.join(ROOT, "..", "youxuan", "index.html"), "utf8").match(/<title>在线优选静态版 v(\d+)<\/title>/);
  assert.ok(webM, "网页标题未找到版本号");
  const android = fs.readFileSync(path.join(ROOT, "android-app", "android", "app", "build.gradle"), "utf8").match(/versionName "([\d.]+)"/)[1];
  assert.ok(w.includes("当前口径：" + desktop + "（网页版 v" + webM[1] + " / 安卓 " + android + "）"), "头部应写明当前口径（桌面/网页/安卓三端联动，不锁死版本号）");
  assert.ok(!/1\.3\.8/.test(w.split("\n").slice(0, 12).join("\n")), "头部注释不应再出现 v1.3.8");
  assert.ok(w.includes("推 v* 标签前"), "要写清发版前需覆盖到 .github/workflows");
});

/* ================= ⑥ 版本（当前 1.3.12 / 网页版 v33） ================ */

test("版本号：桌面 1.3.12（package / lock / 两份 index.html / README / SYNC-RULES）", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.ok(fs.readFileSync(RENDERER, "utf8").includes(VH.badge));
  assert.ok(fs.readFileSync(ROOT_HTML, "utf8").includes(VH.badge));
  assert.ok(fs.readFileSync(README, "utf8").includes("v1.3.11"));
  assert.ok(fs.readFileSync(SYNC_RULES, "utf8").includes("桌面版 1.3.11"));
  assert.ok(pkg.scripts.test.includes("test/v1310-hunt.test.js"));
});
