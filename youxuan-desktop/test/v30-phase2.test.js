/**
 * test/v30-phase2.test.js — 桌面版 1.3.3：网页版 v30 三项移植 + WS 握手探测接进 runTest
 *
 * 覆盖：① probeOnce 超时语义（失败一律 null，不进延迟样本）；② 边缘池
 * （loadState 读回过滤、边缘候选、精测 4 次、判定：入池/晋升/淘汰、lossCap
 * 豁免只给 edgePromoted）；③ 两级标签（isVerifiedCf / qualLevel / qualTagsHtml，
 * wsOk 优先）；④ runTest 接入（下载段之后、定稿之前、保留名单 Top 30、
 * abort 不写 runs）；⑤ 版本断言（徽标 1.3.3 · 基于网页版 v30）。
 * 渲染器函数从交付文件原样抽出（v26v27-sync.test.js 的套路）；对照 IP
 * （8.218.70.238 应判不可用、219.76.13.177 应判可用）只写在
 * test/ws-probe.test.js 的 CONTROL_EXPECTATIONS 与阶段日志里，沙箱不发真实探测。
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
const DESKTOP_PATH = path.join(ROOT, "desktop.js");
const RENDERER_DESKTOP_PATH = path.join(ROOT, "renderer", "desktop.js");
const PKG_PATH = path.join(ROOT, "package.json");

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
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
function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, "block start not found: " + startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, "block end not found: " + endMarker);
  return src.slice(a, b + endMarker.length);
}

/* ================= ① probeOnce：失败一律 null ================= */

function loadProbeOnce(fetchStub, nowValues) {
  let nowIdx = 0;
  const sandbox = {
    window: {},
    performance: { now: () => nowValues[Math.min(nowIdx++, nowValues.length - 1)] },
    fetch: fetchStub,
    AbortController,
    setTimeout, clearTimeout,
    console,
  };
  vm.createContext(sandbox);
  /* 1.3.6：probeOnce 会先 normalizePort 解析端口，沙箱里要把这两个纯函数一起带上 */
  vm.runInContext(extractFunction(rendererScript, "normalizePort"), sandbox);
  vm.runInContext(extractFunction(rendererScript, "resolveProbePort"), sandbox);
  /* 1.3.11：浏览器分支用 urlHostOf 给 IPv6 地址包方括号 */
  sandbox.urlHostOf = (ip) => (String(ip).indexOf(":") >= 0 ? "[" + String(ip).replace(/^\[|\]$/g, "") + "]" : String(ip));
  vm.runInContext(extractFunction(rendererScript, "probeOnce"), sandbox);
  return sandbox.probeOnce;
}

test("1.3.3 probeOnce：快速失败返回 null，不把已耗时间当延迟样本", async () => {
  const probeOnce = loadProbeOnce(() => Promise.reject(new Error("reset")), [1000, 1005]);
  const v = await probeOnce("8.218.70.238", 3000, undefined);
  assert.equal(v, null); /* 旧实现会返回 5（elapsed），v30 改为 null */
});

test("1.3.3 probeOnce：成功仍返回耗时毫秒数", async () => {
  const probeOnce = loadProbeOnce(() => Promise.resolve({}), [1000, 1123]);
  const v = await probeOnce("219.76.13.177", 3000, undefined);
  assert.equal(v, 123);
});

test("1.3.3 probeOnce：超时返回 null（定时器 abort 后 fetch 拒绝）", async () => {
  const fetchStub = (url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener("abort", () => reject(new Error("aborted")));
  });
  const probeOnce = loadProbeOnce(fetchStub, [1000, 1000]);
  const v = await probeOnce("10.255.255.1", 50, undefined);
  assert.equal(v, null);
});

test("1.3.3 probeOnce：源码里不再有失败耗时当样本的分支", () => {
  const src = extractFunction(rendererScript, "probeOnce");
  assert.ok(!src.includes("Math.round(elapsed)"), "fast-failure elapsed sample still present");
  assert.ok(src.includes("return finish(null);"), "v30 null-on-failure not present");
});

/* ================= ② 边缘池：读回过滤 ================= */

function runEdgePoolLoad(d) {
  /* N5-E16 后 loadState 末尾多了 loadSrcHealth 调用、N8 改了 resetDefaults 名，
     块尾锚点改到边缘池 if 的收尾；extractBlock 会把 endMarker 也含进来，
     末尾的 "/* N5" 注释头要去掉再拼函数（与 v135 的 runEdgePoolLoad135 同款） */
  const endMark = "    });\n  }\n  /* N5";
  const block = extractBlock(rendererScript,
    "if(Array.isArray(d.edgePool)){",
    endMark);
  const inner = block.slice(0, block.length - "\n  /* N5".length);
  /* 1.3.11：边缘池过滤改成 normalizeIpAny（v4/v6 都收），注入只判地址形状的桩 */
  const fn = new Function("d", "normalizeIpAny",
    "var edgePool=[];\n" + inner + "\nreturn edgePool;");
  const isIPv4Src = extractFunction(rendererScript, "isIPv4");
  const sb = { Date };
  vm.createContext(sb);
  vm.runInContext(isIPv4Src, sb);
  const normalizeIpAny = (v) => (typeof v === "string" && (sb.isIPv4(v) || (/^[0-9a-f:]+$/i.test(v) && v.indexOf(":") >= 0)) ? v : null);
  return fn.call(null, d, normalizeIpAny);
}

test("1.3.3→1.3.11 边缘池读回：只留合法地址（v4/v6），超 30 天的删掉，无 at 的删掉", () => {
  const now = Date.now();
  const day = 24 * 3600 * 1000;
  const d = { edgePool: [
    { ip: "1.1.1.1", region: "HK", att: 3, fail: 1, samples: [800], at: new Date(now - 29 * day).toISOString() },
    { ip: "2.2.2.2", region: null, att: 3, fail: 1, samples: [], at: new Date(now - 31 * day).toISOString() },
    { ip: "not-an-ip", region: null, att: 3, fail: 1, samples: [], at: new Date(now).toISOString() },
    { ip: "3.3.3.3", region: null, att: 3, fail: 1, samples: [], at: null },
    { ip: "2001:db8::1", region: null, att: 3, fail: 1, samples: [], at: new Date(now).toISOString() },
  ] };
  const pool = runEdgePoolLoad(d);
  /* 1.3.11 起 IPv6 也是合法候选：2001:db8::1 保留，not-an-ip / 过期 / 无 at 的仍删 */
  assert.deepEqual(pool.map((e) => e.ip), ["1.1.1.1", "2001:db8::1"]);
});

test("1.3.3 边缘池读回：超过 200 条只留前 200，att/fail 取整、samples 只留有限数", () => {
  const now = Date.now();
  const mk = (i) => ({ ip: "10.0.0." + (i % 250 + 1), region: null, att: 3.7, fail: 1.2,
    samples: [800, NaN, Infinity, "x", 900], at: new Date(now).toISOString() });
  const d = { edgePool: Array.from({ length: 250 }, (_, i) => mk(i)) };
  const pool = runEdgePoolLoad(d);
  assert.equal(pool.length, 200);
  assert.equal(pool[0].att, 4);
  assert.equal(pool[0].fail, 1);
  assert.deepEqual(pool[0].samples, [800, 900]);
});

test("1.3.3 collectState：边缘池随设置保存（上限 200）", () => {
  const src = extractFunction(rendererScript, "collectState");
  assert.ok(src.includes("edgePool:edgePool.slice(0,200)"), "collectState missing edgePool");
});

/* ================= ② 边缘池：候选与判定 ================= */

function runEdgeVerdict(byIpArr, retestIps, poolIn) {
  const block = extractBlock(rendererScript,
    "var edgeAdded=0, edgePromotedN=0, edgeDroppedN=0;",
    "if(edgeDroppedN) log(\"边缘重测淘汰 \"+edgeDroppedN+\" 个\", \"info\");");
  const fn = new Function("byIp", "edgeRetest", "log", "__poolIn",
    "var edgePool = __poolIn.map(function(e){ var o={}; for(var k in e) o[k]=e[k]; o.samples=(e.samples||[]).slice(); return o; });\n"
    + block
    + "\nreturn {edgePool: edgePool, edgeAdded: edgeAdded, edgePromotedN: edgePromotedN, edgeDroppedN: edgeDroppedN};");
  const byIp = new Map(byIpArr.map((r) => [r.ip, r]));
  const logs = [];
  const log = (m) => logs.push(m);
  const out = fn(byIp, new Set(retestIps), log, poolIn);
  out.logs = logs;
  return out;
}

test("1.3.3 边缘判定：非重测 3 次失败 1 次进池（r.edge 打上），0 次/2 次不进", () => {
  const a = { ip: "1.1.1.1", region: "HK", att: 3, fail: 1, samples: [800, 810] };
  const b = { ip: "1.1.1.2", region: "HK", att: 3, fail: 0, samples: [800, 810, 820] };
  const c = { ip: "1.1.1.3", region: "HK", att: 3, fail: 2, samples: [800] };
  const out = runEdgeVerdict([a, b, c], [], []);
  assert.equal(a.edge, true);
  assert.equal(out.edgeAdded, 1);
  assert.deepEqual(out.edgePool.map((e) => e.ip), ["1.1.1.1"]);
  assert.equal(out.edgePool[0].att, 3);
  assert.equal(out.edgePool[0].fail, 1);
  assert.ok(out.logs.some((m) => m === "边缘池新增 1 个"));
  assert.equal(b.edge, undefined);
  assert.equal(c.edge, undefined);
});

test("1.3.3 边缘判定：已在池中的更新条目不重复入池", () => {
  const a = { ip: "1.1.1.1", region: "HK", att: 3, fail: 1, samples: [800, 810] };
  const poolIn = [{ ip: "1.1.1.1", region: "SG", att: 3, fail: 1, samples: [700], at: "2026-12-01T00:00:00.000Z" }];
  const out = runEdgeVerdict([a], [], poolIn);
  assert.equal(out.edgePool.length, 1);
  assert.equal(out.edgePool[0].region, "HK"); /* 就地更新为本轮地区 */
  assert.deepEqual(out.edgePool[0].samples, [800, 810]);
});

test("1.3.3 边缘判定：重测 5 次失败 ≤1 次晋升（edgePromoted，edge 清掉）", () => {
  const a = { ip: "1.1.1.1", region: "HK", att: 5, fail: 1, samples: [800, 810, 820, 830], edge: true };
  const b = { ip: "1.1.1.2", region: "HK", att: 5, fail: 0, samples: [800, 810, 820, 830, 840] };
  const poolIn = [
    { ip: "1.1.1.1", region: "HK", att: 3, fail: 1, samples: [], at: "2026-12-04T00:00:00.000Z" },
    { ip: "1.1.1.2", region: "HK", att: 3, fail: 1, samples: [], at: "2026-12-04T00:00:00.000Z" },
  ];
  const out = runEdgeVerdict([a, b], ["1.1.1.1", "1.1.1.2"], poolIn);
  assert.equal(a.edgePromoted, true);
  assert.equal(a.edge, false);
  assert.equal(b.edgePromoted, true);
  assert.equal(out.edgePromotedN, 2);
  assert.ok(out.logs.some((m) => m === "边缘重测晋升 2 个"));
  /* 按网页版 v30 原样：晋升不移出池（下轮会再强制重测一次），只记标志 */
  assert.deepEqual(out.edgePool.map((e) => e.ip), ["1.1.1.1", "1.1.1.2"]);
});

test("1.3.3 边缘判定：重测失败 ≥2 次淘汰出池", () => {
  const a = { ip: "1.1.1.1", region: "HK", att: 5, fail: 2, samples: [800, 810, 820] };
  const poolIn = [{ ip: "1.1.1.1", region: "HK", att: 3, fail: 1, samples: [], at: "2026-12-04T00:00:00.000Z" }];
  const out = runEdgeVerdict([a], ["1.1.1.1"], poolIn);
  assert.equal(out.edgePool.length, 0);
  assert.equal(out.edgeDroppedN, 1);
  assert.equal(a.edgePromoted, undefined);
  assert.ok(out.logs.some((m) => m === "边缘重测淘汰 1 个"));
});

test("1.3.3 边缘判定：三项计数为 0 都不记日志；池超 200 截到后 200 条", () => {
  const a = { ip: "1.1.1.1", region: "HK", att: 3, fail: 0, samples: [800] };
  const out = runEdgeVerdict([a], [], []);
  assert.deepEqual(out.logs, []);
  const poolIn = Array.from({ length: 201 }, (_, i) => ({ ip: "10.1.0." + (i + 1), region: null, att: 3, fail: 1, samples: [], at: "2026-12-04T00:00:00.000Z" }));
  const b = { ip: "9.9.9.9", region: "HK", att: 3, fail: 1, samples: [800] };
  const out2 = runEdgeVerdict([b], [], poolIn);
  assert.equal(out2.edgePool.length, 200);
  assert.equal(out2.edgePool[199].ip, "9.9.9.9");
});

function runEdgeCands(runs, byIpArr, retestIps, finalistsIn) {
  const startMarker = "var prevSnap=(runs && runs.length && Array.isArray(runs[0].snapshot))? runs[0].snapshot : [];";
  const endMarker = "if(!finalists.length) return {byIp:byIp, keep:keep, cap:cap};";
  const a = rendererScript.indexOf(startMarker);
  assert.ok(a >= 0, "edgeCands block start not found");
  const b = rendererScript.indexOf(endMarker, a);
  assert.ok(b > a, "edgeCands block end not found");
  const block = rendererScript.slice(a, b); /* 不含尾部的 if(!finalists…) 行（它引用 keep/cap） */
  const fn = new Function("runs", "byIp", "edgeRetest", "finalists", "log",
    block + "\nreturn {edgeCands: edgeCands, finalists: finalists};");
  const byIp = new Map(byIpArr.map((r) => [r.ip, r]));
  const logs = [];
  const out = fn(runs, byIp, new Set(retestIps), finalistsIn.slice(), (m) => logs.push(m));
  out.logs = logs;
  return out;
}

test("1.3.3 边缘候选：首轮失败 + 上轮好 IP 或已在池中才进精测，上限 100", () => {
  const runs = [{ snapshot: [
    { ip: "1.1.1.1", att: 3, fail: 0 },
    { ip: "1.1.1.2", att: 3, fail: 1 },
    { ip: "1.1.1.3", att: 2, fail: 0 },
  ] }];
  const byIpArr = [
    { ip: "1.1.1.1", ok: false, att: 1, fail: 1 }, /* 上轮好 IP */
    { ip: "1.1.1.2", ok: false, att: 1, fail: 1 }, /* 上轮 fail=1，不算好 IP */
    { ip: "1.1.1.3", ok: false, att: 1, fail: 1 }, /* 上轮 att=2，不算好 IP */
    { ip: "1.1.1.4", ok: false, att: 1, fail: 1 }, /* 已在池中 */
    { ip: "1.1.1.5", ok: true, att: 1, fail: 0 },  /* 存活，不进边缘候选 */
  ];
  const out = runEdgeCands(runs, byIpArr, ["1.1.1.4"], [{ ip: "9.9.9.9" }]);
  assert.deepEqual(out.edgeCands.map((r) => r.ip), ["1.1.1.1", "1.1.1.4"]);
  assert.equal(out.finalists.length, 3);
  assert.ok(out.logs.some((m) => m.indexOf("边缘候选 2 个") === 0));
});

test("1.3.3 边缘候选：超过 100 个只取前 100", () => {
  const runs = [{ snapshot: [] }];
  const byIpArr = Array.from({ length: 120 }, (_, i) => ({ ip: "10.2.0." + (i + 1), ok: false, att: 1, fail: 1 }));
  const out = runEdgeCands(runs, byIpArr, byIpArr.map((r) => r.ip), []);
  assert.equal(out.edgeCands.length, 100);
});

test("1.3.3 精测次数：边缘重测测 4 次（本轮共 5 次样本），其他测 2 次", () => {
  assert.ok(rendererScript.includes("var probeN=edgeRetest.has(r.ip)? 4 : 2;"));
  assert.ok(rendererScript.includes("att:(typeof r.att===\"number\"? r.att : 1)+probeN"));
  assert.ok(rendererScript.includes("for(var k=0;k<probeN;k++){"));
});

/* ================= ② lossCap 豁免只给 edgePromoted ================= */

function loadLossHelpers() {
  const names = ["lossOf", "lossPct", "passesLossCap"];
  const pieces = names.map((n) => extractFunction(rendererScript, n));
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

test("1.3.3 passesLossCap：edgePromoted 丢包 20% 过默认 15% 上限也放行；普通 IP 不放", () => {
  const R = loadLossHelpers();
  const promoted = { ip: "1.1.1.1", att: 5, fail: 1, edgePromoted: true };
  const normal = { ip: "1.1.1.2", att: 5, fail: 1 };
  assert.equal(R.passesLossCap(promoted, 15), true);
  assert.equal(R.passesLossCap(normal, 15), false);
  assert.equal(R.passesLossCap({ ip: "1.1.1.3", att: 3, fail: 0 }, 15), true);
  assert.equal(R.passesLossCap(normal, 0), true); /* cap 0 = 不限 */
});

test("1.3.3 __yxKeepFilter：edgePromoted 只豁免丢包上限，最低下载照常筛", () => {
  const m = /window\.__yxKeepFilter = function \(r\) \{/.exec(desktopJs);
  assert.ok(m, "__yxKeepFilter not found in desktop.js");
  const start = m.index + "window.__yxKeepFilter = ".length;
  let i = desktopJs.indexOf("{", start);
  let depth = 0, j = i;
  for (; j < desktopJs.length; j++) {
    if (desktopJs[j] === "{") depth++;
    else if (desktopJs[j] === "}") { depth--; if (depth === 0) break; }
  }
  const fnSrc = desktopJs.slice(start, j + 1);
  const sandbox = {
    DS: { lossCap: 15, minDl: 0, allowRegions: "", blockRegions: "" },
    lossPct: (r) => (r.att ? Math.round((r.fail / r.att) * 100) : null),
    pxSpeedOf: () => null,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext("var __yxKeepFilter = " + fnSrc + ";", sandbox);
  const f = sandbox.__yxKeepFilter;
  assert.equal(f({ ip: "1.1.1.1", att: 5, fail: 1, edgePromoted: true }), true);
  assert.equal(f({ ip: "1.1.1.2", att: 5, fail: 1 }), false);
  /* 豁免只管丢包：晋升 IP 没下载速度仍被 minDl 筛掉 */
  sandbox.DS.minDl = 1;
  assert.equal(f({ ip: "1.1.1.3", att: 5, fail: 1, edgePromoted: true, dl: 0.5 }), false);
  assert.equal(f({ ip: "1.1.1.4", att: 5, fail: 1, edgePromoted: true }), false); /* 无下载数据也被 minDl 筛掉 */
  assert.equal(desktopJs, fs.readFileSync(RENDERER_DESKTOP_PATH, "utf8")); /* 两份副本一致 */
});

/* ================= ③ 两级标签 ================= */

function loadQual() {
  const names = ["lossOf", "lossPct", "isVerifiedCf", "qualLevel", "qualTagsHtml"];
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

test("1.3.3 isVerifiedCf：官方段命中 / 自带 colo / 榜单 colo 任一即通过", () => {
  const R = loadQual();
  assert.equal(R.isVerifiedCf({ ip: "1.1.1.1" }), true); /* isTrueCfIp 命中 */
  assert.equal(R.isVerifiedCf({ ip: "2.2.2.2" }), true); /* pxColoOf 命中 */
  assert.equal(R.isVerifiedCf({ ip: "3.3.3.3", colo: "SIN" }), true);
  assert.equal(R.isVerifiedCf({ ip: "8.218.70.238" }), false);
  assert.equal(R.isVerifiedCf(null), false);
});

test("1.3.3 qualLevel：wsOk 优先——false=wsfail，true=强可用，null/缺失走弱规则", () => {
  const R = loadQual();
  const base = { ip: "1.1.1.1", ok: true, avg: 800, att: 3, fail: 0 };
  assert.equal(R.qualLevel({ ...base, wsOk: true }), "usable");
  assert.equal(R.qualLevel({ ...base, wsOk: false }), "wsfail");
  assert.equal(R.qualLevel({ ...base, wsOk: null }), "usable"); /* 隧道问题不扣分 */
  assert.equal(R.qualLevel({ ...base }), "usable"); /* 弱规则 att>=3 fail==0 */
  assert.equal(R.qualLevel({ ...base, wsOk: true, fail: 1, att: 5 }), null); /* 晋升 IP 不标可用 */
  assert.equal(R.qualLevel({ ...base, wsOk: false, ip: "8.218.70.238" }), "wsfail"); /* wsOk 排在未验证之前 */
  assert.equal(R.qualLevel({ ip: "8.218.70.238", ok: true, avg: 130, att: 3, fail: 0 }), "unverified");
  assert.equal(R.qualLevel({ ...base, wsOk: true, ip: "8.218.70.238" }), "unverified"); /* WS 通但未验证仍不进推荐榜 */
  assert.equal(R.qualLevel({ ...base, att: 2, fail: 0 }), null); /* 弱规则要求 att>=3 */
  assert.equal(R.qualLevel({ ...base, wsOk: true, att: 1, fail: 0 }), "usable"); /* 强资格不再要求 att>=3 */
  assert.equal(R.qualLevel({ ...base, ok: false }), null);
  assert.equal(R.qualLevel({ ...base, avg: null }), null);
  assert.equal(R.qualLevel(null), null);
});

test("1.3.3 qualTagsHtml：推荐/可用/未验证/WS 未通过/边缘五种标签", () => {
  const R = loadQual();
  const usable = { ip: "1.1.1.1", ok: true, avg: 800, att: 3, fail: 0, wsOk: true };
  assert.ok(R.qualTagsHtml(usable, 900).includes("推荐"), "avg<=med 应为推荐");
  assert.ok(!R.qualTagsHtml(usable, 900).includes(">可用<"), "推荐行不应另带可用");
  assert.ok(R.qualTagsHtml(usable, 700).includes(">可用<"), "avg>med 应为可用");
  assert.ok(R.qualTagsHtml(usable, null).includes(">可用<"), "无可用中位数时应为可用");
  const unv = { ip: "8.218.70.238", ok: true, avg: 130, att: 3, fail: 0 };
  assert.ok(R.qualTagsHtml(unv, null).includes("未验证真 CF"));
  const wsf = { ip: "1.1.1.1", ok: true, avg: 800, att: 3, fail: 0, wsOk: false };
  assert.ok(R.qualTagsHtml(wsf, null).includes("WS 未通过"));
  const edge = { ip: "1.1.1.1", ok: true, avg: 800, att: 3, fail: 1, edge: true };
  assert.ok(R.qualTagsHtml(edge, null).includes("边缘·待重测"));
  assert.ok(!R.qualTagsHtml(edge, null).includes("可用"), "边缘 IP 不标可用");
  assert.equal(R.qualTagsHtml({ ip: "1.1.1.1", ok: false, avg: null, att: 1, fail: 1 }, null), "");
});

/* ================= ④ runTest 接入 WS 探测 ================= */

test("1.3.3 runTest 接入：下载段 → WS 段（保留名单）→ 定稿写 runs，顺序不可颠倒", () => {
  const dl = rendererScript.indexOf("__yxDownloadStage(done.byIp, ctrl.signal)");
  const ws = rendererScript.indexOf("__yxWsProbeStage(wsKept, ctrl.signal)");
  const unshift = rendererScript.indexOf("runs.unshift({");
  const afterRun = rendererScript.indexOf("__yxDesktopAfterRun({");
  assert.ok(dl > 0 && ws > 0 && unshift > 0 && afterRun > 0, "wiring anchors missing");
  assert.ok(dl < ws, "WS stage must run after download stage");
  assert.ok(ws < unshift, "runs must be written only after WS stage");
  assert.ok(unshift < afterRun, "after-run hook stays after runs write");
  assert.ok(rendererScript.includes("wsKept=wsKept.concat(g.kept);"), "WS input must be the kept list");
  assert.ok(rendererScript.includes("wsKept=sortAlive(wsKept, \"quality\");"), "WS input sorted by quality");
});

test("1.3.3/1.3.15 runTest 接入：WS 段与下载段中止都不写 runs、不发通知，只走 finishStoppedRun 保留结果", () => {
  const unshift = rendererScript.indexOf("runs.unshift({");
  const afterRun = rendererScript.indexOf("__yxDesktopAfterRun({");
  const wsAbort = rendererScript.indexOf('finishStoppedRun("WS 握手探测段")');
  assert.ok(wsAbort > 0, "WS abort branch missing");
  assert.ok(wsAbort < unshift, "WS abort must return before runs write");
  assert.ok(wsAbort < afterRun, "WS abort must return before after-run hook");
  const dlAbort = rendererScript.indexOf('finishStoppedRun("下载 / 稳定性复测段")');
  assert.ok(dlAbort > 0 && dlAbort < unshift, "download abort branch must stay before runs write");
  /* 1.3.15：停止不再只打一句日志，而是把已测结果定版（可看可导） */
  const fin = extractFunction(rendererScript, "finishStoppedRun");
  assert.ok(/phase="stopped"/.test(fin), "finishStoppedRun 要把 phase 置 stopped");
  assert.ok(fin.includes("runMeta="), "停止后统计卡片要按已测条数显示");
  assert.ok(fin.includes("renderAll()"), "停止后要重排本页");
  assert.ok(!fin.includes("runs.unshift"), "停止分支绝不能写 runs");
  assert.ok(!fin.includes("__yxDesktopAfterRun"), "停止分支绝不能发通知/自动推送");
});

test("1.3.3 runTest 接入：WS 只测保留名单前 30（stage 内切片），无桥接时跳过", () => {
  assert.ok(desktopJs.includes("var kept = (keptList || []).slice(0, 30);"), "stage must slice Top 30");
  assert.ok(rendererScript.includes("typeof window.__yxWsProbeStage===\"function\")? window.__yxWsProbeStage(wsKept, ctrl.signal) : Promise.resolve()"),
    "no-bridge fallback must skip WS stage");
});

/* ================= ⑤ 版本与渲染接线 ================= */

test("版本号与徽标一致（当前 1.3.13 · 基于网页版 v34）；根副本逐字节相同", () => {
  assert.ok(rendererHtml.includes("桌面版 v1.3.15 · 基于网页版 v36"));
  assert.ok(fs.readFileSync(ROOT_HTML_PATH, "utf8").includes("桌面版 v1.3.15 · 基于网页版 v36"));
  assert.equal(JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version, "1.3.15");
  assert.equal(rendererHtml, fs.readFileSync(ROOT_HTML_PATH, "utf8")); /* 根目录是同款副本 */
});

test("1.3.3 渲染接线：qualtag 样式、每组可用中位数、rankingSub 有 v30 标签说明", () => {
  assert.ok(rendererHtml.includes(".qualtag.rec"), "qualtag CSS missing");
  assert.ok(rendererHtml.includes(".qualtag.wsfail"), "wsfail CSS missing");
  assert.ok(rendererScript.includes("var usableAvgs=g.alive.filter(function(r){ return qualLevel(r)===\"usable\"; }).map(function(r){ return r.avg; });"));
  assert.ok(rendererScript.includes("var usableMed=usableAvgs.length? median(usableAvgs) : null;"));
  assert.ok(rendererScript.includes("resultRow(r,i, rankDlHtml(r), true, usableMed)"));
  assert.ok(rendererScript.includes("两级标签"), "rankingSub v30 note missing");
  assert.ok(rendererScript.includes("WS 握手探测是桌面版专属"), "rankingSub WS note missing");
  assert.ok(rendererScript.includes("边缘池重测通过的 IP 会保留，但因 5 次里有 1 次失败，不标「可用」"));
});
