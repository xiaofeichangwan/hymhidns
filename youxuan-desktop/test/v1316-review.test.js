/**
 * test/v1316-review.test.js — 桌面版 1.3.16 / 网页版 v37 / 安卓 1.3.4
 * 「TXT 导出 IPv6 方括号、复制带端口开关、CSV 端口写法、替换式刷新、DNS 半成功、稳定性说明与死代码」
 *
 * 覆盖（对应交付 brief 的 1–4 节）：
 *  ① TXT 导出 IPv6 统一包方括号（五份文件，行为级）；
 *  ② 复制带端口开关（默认开、存本地、关掉复制裸地址；五份文件都有控件）；
 *  ③ CSV 端口写法 separate / same（同列时 ip 列带端口、port 列留空）；
 *  ④ 替换式刷新（纯函数 qualityReplaceDrop：只删优质源写入且本轮没再出现的条目，默认关）；
 *  ⑤ DNS 推送半成功（applySummary / half、桌面端 🟡 日志与「不解锁自动推送」）；
 *  ⑥ 稳定性说明（黄色档位需 ≥3 轮）+ 桌面死代码 stabilityRoundsVal 已删；
 *  ⑦ F3：README / SYNC-RULES 历史章节行尾的 1.3.15 补记；
 *  ⑧ 版本与发版纪律（三端版本、工作流正本口径、updates.json 不超前）。
 *
 * 全部离线：渲染器 / 网页版函数从交付文件原样抽出，桌面主进程模块直接 require。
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
const WEB_PATH = require("../config").paths.webHtml;
const ANDROID_WWW = path.join(ROOT, "android-app", "www", "index.html");
const ANDROID_ASSETS = path.join(ROOT, "android-app", "android", "app", "src", "main", "assets", "public", "index.html");
const PKG_PATH = path.join(ROOT, "package.json");
const LOCK_PATH = path.join(ROOT, "package-lock.json");
const README_PATH = path.join(ROOT, "README.md");
const SYNC_PATH = path.join(ROOT, "SYNC-RULES.md");
const UPDATES_PATH = path.join(ROOT, "updates.json");
const DESKTOP_JS = path.join(ROOT, "desktop.js");
const DNS_JS = path.join(ROOT, "dns.js");
const WORKFLOW = path.join(ROOT, "..", "ci", "workflow-ci-and-build.yml");
const ANDROID_GRADLE = path.join(ROOT, "android-app", "android", "app", "build.gradle");
const ANDROID_PKG = path.join(ROOT, "android-app", "package.json");
const ANDROID_LOCK = path.join(ROOT, "android-app", "package-lock.json");

const FIVE = [HTML_PATH, ROOT_HTML_PATH, WEB_PATH, ANDROID_WWW, ANDROID_ASSETS];
const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const webHtml = fs.readFileSync(WEB_PATH, "utf8");
const webScript = webHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const desktopJs = fs.readFileSync(DESKTOP_JS, "utf8");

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

/* 导出 / 复制相关的纯函数装载器：$ 由每个用例自己给 */
function loadExport(src, values) {
  const vals = Object.assign({ expPort: "443", expFormat: "txt", expMinDl: "", expCsvPort: "separate" }, values || {});
  const sandbox = {
    console, Math, JSON, String, Number, Array, Object, isFinite, isNaN, Infinity, NaN,
    window: {},
    TextEncoder,
  };
  vm.createContext(sandbox);
  sandbox.$ = (id) => {
    if (id === "expCopyPort") return Object.prototype.hasOwnProperty.call(vals, "expCopyPortChecked") ? { checked: vals.expCopyPortChecked } : { checked: true };
    return { value: Object.prototype.hasOwnProperty.call(vals, id) ? vals[id] : "" };
  };
  vm.runInContext([
    extractFunction(src, "normalizePort"),
    extractFunction(src, "urlHostOf"),
    extractFunction(src, "isIpTextV6"),
    extractFunction(src, "normalizeIpV6"),
    extractFunction(src, "copyPortOf"),
    extractFunction(src, "copyWithPortOn"),
    extractFunction(src, "copyAddrOf"),
    extractFunction(src, "csvPortSameCol"),
    extractFunction(src, "csvCell"),
    extractFunction(src, "exportText"),
  ].join("\n"), sandbox);
  return sandbox;
}

/* ================= ① TXT 导出 IPv6 方括号 ================= */

test("1.3.16 ①：TXT 导出的 IPv6 条目统一成 [v6]:端口#备注，与 copyAddrOf 同口径（五份文件）", () => {
  for (const p of FIVE) {
    const src = fs.readFileSync(p, "utf8").match(/<script>([\s\S]*?)<\/script>/)[1];
    const H = loadExport(src);
    H.exportKept = () => [{ ip: "2606:4700::1" }, { ip: "1.1.1.1" }, { ip: "2606:4700::2", port: 8443 }];
    H.remarkText = (r) => (r.port ? "自定义" : "JP");
    const out = H.exportText().text.split("\n");
    assert.equal(out[0], "[2606:4700::1]:443#JP", p + " IPv6 必须包方括号");
    assert.equal(out[1], "1.1.1.1:443#JP", p + " IPv4 原样");
    assert.equal(out[2], "[2606:4700::2]:443#自定义", p + " 备注照旧，端口用导出页默认端口");
    assert.ok(!/^2606:4700::1:443#/.test(out[0]), p + " 不许再出现 2606:4700::1:443#… 的旧写法");
  }
});

test("1.3.16 ①：TXT 分支源码用 urlHostOf(r.ip)，不允许退回裸 r.ip 拼接", () => {
  for (const p of FIVE) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes('urlHostOf(r.ip)+":"+port+"#"+remarkText(r)'), p + " TXT 导出没走 urlHostOf");
    assert.ok(!html.includes('return r.ip+":"+port+"#"+remarkText(r);'), p + " 旧的裸 IP 拼接还在");
  }
});

/* ================= ② 复制带端口开关 ================= */

test("1.3.16 ②：复制带端口默认开；关掉复制裸地址（IPv6 不带方括号）", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const on = loadExport(src);
    assert.equal(on.copyAddrOf({ ip: "1.1.1.1" }), "1.1.1.1:443", name + " 默认应带端口");
    assert.equal(on.copyAddrOf({ ip: "2606:4700::1" }), "[2606:4700::1]:443", name + " 默认 IPv6 方括号");
    const off = loadExport(src, { expCopyPortChecked: false });
    assert.equal(off.copyAddrOf({ ip: "1.1.1.1" }), "1.1.1.1", name + " 关掉后复制裸 IPv4");
    assert.equal(off.copyAddrOf({ ip: "2606:4700::1" }), "2606:4700::1", name + " 关掉后 IPv6 不带方括号");
    assert.equal(off.copyAddrOf({ ip: "1.1.1.1", port: 2053 }), "1.1.1.1", name + " 关掉后自带端口也不拼");
    /* 没有控件时（测试沙箱 / 旧页面）按默认开处理 */
    const none = loadExport(src, {});
    none.$ = () => null;
    assert.equal(none.copyWithPortOn(), true, name + " 无控件时默认开");
  }
});

test("1.3.16 ②：五份文件都有「复制带端口」复选框（默认勾选），设置会存本地并读回", () => {
  for (const p of FIVE) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes('id="expCopyPort" checked'), p + " 缺默认勾选的复制带端口开关");
  }
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(src.includes("copyPort:copyWithPortOn()"), name + " collectState 没存开关");
    assert.ok(src.includes('if(typeof ex.copyPort==="boolean") $("expCopyPort").checked=ex.copyPort;'), name + " loadState 没读回开关");
    assert.ok(src.includes('$("expCopyPort").checked=true'), name + " 重置默认没恢复勾选");
    const row = extractFunction(src, "resultRow");
    assert.ok(/data-copy="'\+esc\(copyAddrOf\(r\)\)/.test(row), name + " 结果行复制没接 copyAddrOf");
  }
});

/* ================= ③ CSV 端口写法 ================= */

test("1.3.16 ③：CSV 默认独立端口列；选「与 IP 同列」时 ip 列写 IP:端口、port 列留空", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    function csv(values, rows) {
      const H = loadExport(src, values);
      H.exportKept = () => rows;
      H.pxSpeedOf = () => null;
      H.dlValueOf = () => null;
      H.carrierInfoOf = () => null;
      H.resultAsn = () => "";
      H.lossPct = () => null;
      H.pxColoOf = () => "";
      H.sourceLabelOf = () => "";
      H.effCc = () => null;
      H.regionName = () => "未知";
      return H.exportText().text.split("\n");
    }
    const rows = [{ ip: "1.1.1.1" }, { ip: "2606:4700::1" }];
    const sep = csv({ expFormat: "csv", expCsvPort: "separate" }, rows);
    assert.ok(sep[1].startsWith("1.1.1.1,443,"), name + " 默认第一列是裸 IP、第二列端口");
    assert.ok(sep[2].startsWith("2606:4700::1,443,"), name + " 默认 IPv6 不包方括号");
    const same = csv({ expFormat: "csv", expCsvPort: "same" }, rows);
    assert.ok(same[1].startsWith("1.1.1.1:443,,"), name + " 同列模式 IPv4 应写 IP:端口、端口列留空");
    assert.ok(same[2].startsWith("[2606:4700::1]:443,,"), name + " 同列模式 IPv6 用 [v6]:端口");
    assert.equal(same[0], sep[0], name + " 表头不变");
    assert.ok(same[0].split(",").length >= 15, name + " 列数不能少");
    assert.equal(same[0].split(",").length, sep[0].split(",").length, name + " 两种写法列数必须一致");
  }
});

test("1.3.16 ③：五份文件都有 CSV 端口写法控件（默认 separate），设置会存本地", () => {
  for (const p of FIVE) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes('id="expCsvPort"'), p + " 缺 CSV 端口写法下拉");
    assert.ok(html.includes('<option value="separate" selected>'), p + " 默认应为独立端口列");
  }
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(src.includes('csvPort:(elVal("expCsvPort", "separate")==="same"? "same" : "separate")'), name + " collectState 没存 CSV 端口写法");
    assert.ok(src.includes('if(ex.csvPort==="same" || ex.csvPort==="separate") $("expCsvPort").value=ex.csvPort;'), name + " loadState 没读回");
  }
});

/* ================= ④ 替换式刷新 ================= */

test("1.3.16 ④：qualityReplaceDrop 只删「优质源写入、本轮没再出现」的条目，其它来源保留", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    const fn = extractFunction(src, "qualityReplaceDrop");
    const sandbox = { Array, Object };
    vm.createContext(sandbox);
    vm.runInContext(fn, sandbox);
    const pool = new Map([["a", {}], ["b", {}], ["c", {}], ["d", {}]]);
    const srcMap = new Map([["a", "quality"], ["b", "paste"], ["c", "quality"], ["d", "proxy"]]);
    const drop = (p, m, keep) => Array.from(sandbox.qualityReplaceDrop(p, m, keep, "quality"));
    assert.deepEqual(drop(pool, srcMap, ["a"]), ["c"], name + " 只删 c（a 本轮还在；b/d 不是优质源）");
    assert.deepEqual(drop(pool, srcMap, ["a", "c"]), [], name + " 都还在就不删");
    assert.deepEqual(drop(pool, srcMap, []), ["a", "c"], name + " 本轮空结果会清掉旧优质条目");
    assert.deepEqual(drop(null, srcMap, []), [], name + " 空池安全");
  }
});

test("1.3.16 ④：替换式刷新默认关，优质源卡片有「刷新方式」，接线在写入前", () => {
  for (const [name, src] of [["桌面", rendererScript], ["网页版", webScript]]) {
    assert.ok(src.includes("var REFRESH_REPLACE_DEFAULT = false;"), name + " 默认必须关");
    assert.ok(src.includes('id="refreshModeSel"'), name + " 缺刷新方式下拉");
    assert.ok(src.includes('refreshReplace=(this.value==="replace");'), name + " 下拉没接状态");
    assert.ok(src.includes("refreshReplace:refreshReplace"), name + " 状态没存");
    assert.ok(src.includes('if(typeof d.refreshReplace==="boolean") refreshReplace=d.refreshReplace;'), name + " 状态没读回");
    const fn = extractFunction(src, "fetchQualityLive");
    const drop = fn.indexOf('qualityReplaceDrop(pool, srcOfIp, keepIps, "quality")');
    const add = fn.indexOf('addToPool(allEntries, "quality")');
    assert.ok(drop > 0 && add > 0 && drop < add, name + " 必须先去重清理再写入");
    assert.ok(fn.includes("if(refreshReplace){"), name + " 清理必须在开关里");
  }
});

/* ================= ⑤ DNS 半成功 ================= */

test("1.3.16 ⑤：dns.js 三个 provider 共用 applySummary；一条失败继续后面的目标（行为级 Cloudflare）", async () => {
  const dns = require(DNS_JS);
  const src = fs.readFileSync(DNS_JS, "utf8");
  assert.ok(src.includes("function applySummary(applied, failed, error)"), "缺 applySummary");
  const cf = extractFunctionFrom(src, "cfApplyPlan");
  assert.ok(cf.includes("continue;"), "Cloudflare 计划遇到失败后要继续");
  assert.ok(cf.includes("applySummary(applied, failed)"), "Cloudflare 没走统一汇总");
  for (const name of ["dnspodApplyPlan", "aliyunApplyPlan"]) {
    const fn = extractFunctionFrom(src, name);
    assert.ok(fn.includes("applySummary(applied, failed)"), name + " 没走统一汇总");
    assert.ok(fn.includes("continue;"), name + " 遇到失败后要继续");
  }
  const plan = [
    { action: "update", target: { type: "A", name: "yx.example.com", content: "2.2.2.2" }, existing: { id: "a1" } },
    { action: "create", target: { type: "A", name: "cm.yx.example.com", content: "2.2.2.2" }, existing: null },
  ];
  let n = 0;
  const okThenBad = async () => {
    n++;
    const body = n === 1 ? { success: true, result: { id: "a1" } } : { success: false, errors: [{ message: "bad" }] };
    return { ok: n === 1, status: n === 1 ? 200 : 400, json: async () => body, text: async () => JSON.stringify(body) };
  };
  const r = await dns.cfApplyPlan({ token: "t", zoneId: "z" }, plan, { fetchImpl: okThenBad });
  assert.equal(r.ok, false);
  assert.equal(r.half, true, "有写入也有失败应报半成功");
  assert.equal(r.applied.length, 1);
  assert.equal(r.failed.length, 1);
});

test("1.3.16 ⑤：桌面端半成功有 🟡 日志与提示，且不解锁定时自动推送", () => {
  const sb = {};
  vm.createContext(sb);
  vm.runInContext("var window={};\n" + extractFunction(desktopJs, "dnsApplyCounts"), sb);
  assert.deepEqual(JSON.parse(JSON.stringify(sb.dnsApplyCounts({
    applied: [{ result: "ok" }, { result: "noop" }], failed: [{}],
  }))), { ok: 1, bad: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(sb.dnsApplyCounts({ ok: true, applied: [] }))), { ok: 0, bad: 0 });

  assert.ok(desktopJs.includes("DNS 推送半成功（🟡）"), "手动推送缺半成功日志");
  assert.ok(desktopJs.includes("定时自动推送半成功（🟡）"), "定时推送缺半成功日志");
  const pushBlock = desktopJs.slice(desktopJs.indexOf('NATIVE.dnsPush(dnsCfg(), lastPlan)'), desktopJs.indexOf('on("yxTgTest"'));
  assert.ok(pushBlock.includes("res.half"), "手动推送没判 half");
  assert.ok(!pushBlock.includes("DS.dnsPushConfirmed = true;\n          saveDS();\n          log(\"DNS 推送半成功"), "半成功分支不许解锁自动推送");
  const halfAt = pushBlock.indexOf("res.half");
  const confirmAt = pushBlock.indexOf("DS.dnsPushConfirmed = true;");
  assert.ok(confirmAt >= 0 && confirmAt < halfAt, "解锁只能在完整成功分支里");
});

function extractFunctionFrom(src, name) {
  return extractFunction(src, name);
}

/* ================= ⑥ 稳定性说明 + 死代码 ================= */

test("1.3.16 ⑥：桌面版页说明写明黄色档位 60–89% 需 ≥3 轮；默认轮数仍是 1", () => {
  assert.ok(desktopJs.includes("黄色档位（60–89%）需设 ≥3 轮才可达，默认 1 轮只会出现 0% 或 100%"),
    "桌面版页缺黄带说明");
  assert.ok(desktopJs.includes("<option value=\"1\">1 轮</option>"), "默认 1 轮选项不见了");
  assert.ok(desktopJs.includes("stabilityRounds: 1"), "DS 默认轮数应为 1");
});

test("1.3.16 ⑥：两份桌面 index.html 已删零调用的 stabilityRoundsVal / STAB_ROUNDS_DEFAULT；网页版口径函数保留", () => {
  for (const p of [HTML_PATH, ROOT_HTML_PATH]) {
    const src = fs.readFileSync(p, "utf8");
    assert.ok(!/function stabilityRoundsVal\s*\(/.test(src), p + " 还留着零调用的 stabilityRoundsVal");
    assert.ok(!src.includes("STAB_ROUNDS_DEFAULT"), p + " 还留着只服务死代码的 STAB_ROUNDS_DEFAULT");
    assert.ok(src.includes("__yxStabilityRounds"), p + " 说明注释丢了");
  }
  assert.equal((webScript.match(/function stabilityRoundsVal\s*\(/g) || []).length, 1, "网页版口径函数应保留一份");
  /* 网页版一侧的 stability* 纯函数：除口径函数外都在生产代码里有调用点（stabTagHtml 在结果行、
     stabilityCandidatesOf / stabilityPctOf 由桌面阶段函数与测试调用） */
  for (const fn of ["stabilityPctOf", "stabilityCandidatesOf", "stabTagHtml"]) {
    assert.ok(new RegExp("function " + fn + "\\s*\\(").test(webScript), "网页版缺 " + fn);
  }
  assert.ok(extractFunction(webScript, "resultRow").includes("stabTagHtml(r)"), "结果行没接稳定性标签");
  for (const call of ["stabilityCandidatesOf(byIp)", "stabilityPctOf("]) {
    assert.ok(desktopJs.includes(call), "桌面阶段函数没用 " + call);
  }
});

/* ================= ⑦ F3：历史章节行尾补记 ================= */

test("1.3.16 ⑦：README / SYNC-RULES 的 1.3.14、1.3.13 历史段落只在行尾补了指向 1.3.15 的说明", () => {
  const readme = fs.readFileSync(README_PATH, "utf8");
  assert.ok(readme.includes("（1.3.16 补记：1.3.15 起 joname1 v6 已整条移除，实时源 19 → 18，`shared-v6-set` 随之作废；本段是 1.3.14 当时的历史口径。）"),
    "README 历史段落缺补记");
  const sync = fs.readFileSync(SYNC_PATH, "utf8");
  assert.ok(sync.includes("（1.3.16 补记：1.3.15 起 joname1 v6 已移除，实时源为 18 个；本段保留 1.3.13 当时口径。）"),
    "SYNC-RULES 1.3.13 段落缺补记");
  assert.ok(sync.includes("（1.3.16 补记：1.3.15 起 joname1 v6 整条移除、`shared-v6-set` 作废，改为 `QUALITY_UPSTREAM_GROUPS` 的 leilaomi-cml / lzj 两组；本段保留 1.3.14 当时口径。）"),
    "SYNC-RULES 1.3.14 段落缺补记");
  /* 历史正文没有改：1.3.14 的 19 源清单与 shared-v6-set 原文仍在 */
  assert.ok(sync.includes("`jonamev6` 与 `leilaomi` 同标中性上游键 `upstream:\"shared-v6-set\"`"), "1.3.14 历史正文被改动了");
});

/* ================= ⑧ 版本与发版纪律 ================= */

test("1.3.16 ⑧：桌面 1.3.16 / 网页版 v37 / 安卓 1.3.4（versionCode 8）", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.equal(fs.readFileSync(HTML_PATH, "utf8"), fs.readFileSync(ROOT_HTML_PATH, "utf8"), "两份 index.html 必须逐字节一致");
  for (const p of [HTML_PATH, ROOT_HTML_PATH]) {
    assert.ok(fs.readFileSync(p, "utf8").includes(VH.badge), p + " 徽标未升");
  }
  assert.ok(webHtml.includes(VH.webTitle));
  assert.ok(webHtml.includes(VH.webBadgeSpan));
  const gradle = fs.readFileSync(ANDROID_GRADLE, "utf8");
  assert.match(gradle, new RegExp("versionCode " + VH.androidVersionCode));
  assert.ok(gradle.includes('versionName "' + VH.androidVersion + '"'));
  assert.equal(JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8")).version, VH.androidVersion);
  const alock = JSON.parse(fs.readFileSync(ANDROID_LOCK, "utf8"));
  assert.equal(alock.version, VH.androidVersion);
  assert.equal(alock.packages[""].version, VH.androidVersion);
  assert.ok(fs.readFileSync(README_PATH, "utf8").includes("v" + VH.pkgVersion));
  assert.ok(fs.readFileSync(SYNC_PATH, "utf8").includes("桌面版 " + VH.pkgVersion));
});

test("1.3.16 ⑧：安卓 www / assets 已按新徽标与本次改动同步，且不带桌面专属面板", () => {
  for (const p of [ANDROID_WWW, ANDROID_ASSETS]) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes(VH.badge), p + " 未同步新徽标");
    assert.ok(html.includes('id="expCopyPort"'), p + " 未同步复制带端口开关");
    assert.ok(html.includes('id="expCsvPort"'), p + " 未同步 CSV 端口写法");
    assert.ok(html.includes('id="refreshModeSel"'), p + " 未同步替换式刷新");
    assert.ok(html.includes('urlHostOf(r.ip)+":"+port+"#"'), p + " 未同步 TXT IPv6 方括号");
    assert.ok(!html.includes('id="yxRouteBar"'), p + " 安卓副本不应带桌面专属路由面板");
  }
});

test("1.3.16 ⑧：工作流正本口径已跟进；updates.json 不超前、下载地址与版本一致", () => {
  const wf = fs.readFileSync(WORKFLOW, "utf8");
  assert.ok(wf.includes("当前口径：" + VH.pkgVersion + "（网页版 v" + VH.webVersion + " / 安卓 " + VH.androidVersion + "）"), "工作流正本头部没跟进");
  const up = JSON.parse(fs.readFileSync(UPDATES_PATH, "utf8"));
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  assert.match(up.windows.version, /^\d+\.\d+\.\d+$/);
  assert.ok(cmp(up.windows.version, pkg.version) <= 0, "清单 windows 不能超前于开发版本");
  assert.ok(up.windows.downloadUrl.endsWith("youxuan-desktop-" + up.windows.version + "-portable.exe"));
  assert.match(up.windows.sha256, /^[0-9a-f]{64}$/);
  const apkg = JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8")).version;
  assert.ok(cmp(up.android.version, apkg) <= 0, "清单 android 不能超前于开发版本");
  assert.ok(up.android.downloadUrl.match(new RegExp("youxuan-android-" + up.android.version.replace(/\./g,"\\.") + "-(?:release|debug)\\.apk$")));
});

test("1.3.16 ⑧：package.json 的 test 脚本已收录本文件", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  assert.ok(pkg.scripts.test.includes("test/v1316-review.test.js"), "test 脚本未补 v1316");
});
