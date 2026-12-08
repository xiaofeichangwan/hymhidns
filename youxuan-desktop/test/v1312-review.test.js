/**
 * test/v1312-review.test.js — 1.3.12 起的评审收尾用例（IPv6 全同步、嵌入式 IPv4 拦截、P2/P3 收尾）
 *
 * 说明：本文件的用例随交付版本持续维护，版本断言一律跟当前版本走，不在文件头锁死历史版本号
 * （1.3.15 起按评审要求删掉了「1.3.12 / v33 / 1.3.0」这种过期写法）。
 *
 * 覆盖：
 *  ① 嵌入式 IPv4-mapped IPv6 拦截（用户定口径）：`::ffff:1.2.3.4`、`[::ffff:1.2.3.4]:443`、
 *     带 #标注、`::1.2.3.4`（IPv4-compatible）与 JSON 里的同款写法，一律 invalid + invalidV6，
 *     绝不回退到 v4 子串把尾巴抠进池；桌面渲染器与网页版 v33 两边同口径；
 *  ② P3-1：tracehunt 的 recordRow 已删掉无人读取的 reachedTarget（两份副本一致）；
 *  ③ P3：fetchQualitySource("yilovezy") 四个文件都 200 但有效条目为 0 → 抛错，不静默记「获得 0 个」；
 *  ④ CF_IPS6_CIDRS 快照可见性：fetchQualityLive 打快照日期（2026-12-05）与段数，
 *     v6 被段过滤全筛掉 / 部分筛掉各记一行提示；
 *  ⑤ 网页版 v33 同步：IPv6 解析器、CF_IPS6_CIDRS 七段 + ipv6InCidr、urlHostOf 方括号 URL
 *     （探测与 vless/trojan 节点链接）、liaowan / yilovezy（含 CSV）两个实时源、
 *     v32 遗留的 normalizePort / resolveProbePort 缺失补齐、版本标题 v33；
 *  ⑥ 版本与发版纪律：桌面 / 网页版 / 安卓三端版本跟随当前交付（见下方版本用例）、
 *     updates.json 不提前写未发版版本、两份 index.html 与两份 tracehunt.js 逐字节一致、安卓 www 已同步。
 * 全部离线：渲染器/网页版函数从交付文件原样抽出，网络用桩。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const RENDERER = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML = path.join(ROOT, "index.html");
const WEB_HTML = path.join(ROOT, "..", "youxuan", "index.html");
const HUNT_JS = path.join(ROOT, "tracehunt.js");
const HUNT_RENDERER_JS = path.join(ROOT, "renderer", "tracehunt.js");
const PKG = path.join(ROOT, "package.json");
const LOCK = path.join(ROOT, "package-lock.json");
const README = path.join(ROOT, "README.md");
const SYNC_RULES = path.join(ROOT, "SYNC-RULES.md");
const UPDATES = path.join(ROOT, "updates.json");
const ANDROID_GRADLE = path.join(ROOT, "android-app", "android", "app", "build.gradle");
const ANDROID_PKG = path.join(ROOT, "android-app", "package.json");
const ANDROID_WWW = path.join(ROOT, "android-app", "www", "index.html");
const ANDROID_ASSETS = path.join(ROOT, "android-app", "android", "app", "src", "main", "assets", "public", "index.html");
const WORKFLOW_MIRROR = path.join(ROOT, "..", "ci", "workflow-ci-and-build.yml");

const rendererHtml = fs.readFileSync(RENDERER, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const webHtml = fs.readFileSync(WEB_HTML, "utf8");
const webScript = webHtml.match(/<script>([\s\S]*?)<\/script>/)[1];

/* ---------------- 抽取工具（与 v1311 / v29 同一套路） ---------------- */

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
function extractVar(src, name) {
  const re = new RegExp("var " + name + "\\s*=\\s*\\{");
  const m = re.exec(src);
  assert.ok(m, "var " + name + " not found");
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
function extractArrayVar(src, name) {
  const re = new RegExp("var " + name + "\\s*=\\s*\\[");
  const m = re.exec(src);
  assert.ok(m, "var " + name + " not found");
  let i = src.indexOf("[", m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "[") depth++;
    else if (src[j] === "]") {
      depth--;
      if (depth === 0) return src.slice(m.index, j + 1);
    }
  }
  throw new Error("unbalanced brackets for " + name);
}
function extractStringVar(src, name) {
  const m = src.match(new RegExp('var ' + name + ' = "[^"]*";'));
  assert.ok(m, "var " + name + " not found");
  return m[0];
}
function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, "block start not found: " + startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, "block end not found: " + endMarker);
  return src.slice(a, b + endMarker.length);
}

const PARSE_START = "/* 解析列表文本：纯 IP、IP:端口#地区、CIDR 段、中文名";
const PARSE_END = "  return {entries:entries, cidrs:cidrs, invalid:invalid, invalidV6:invalidV6, netZero:netZero};\n}";

/** 只装解析器 + v6 段校验 + 两个新源；桌面/网页同一套装法，方便两边对照 */
function loadParser(src) {
  const sandbox = {
    window: {},
    pool: new Map(),
    srcOfIp: new Map(),
    srcStats: {},
    cfState: { cidrs: ["104.16.0.0/13"], fetchedAt: null, loading: false, error: false },
    busyKey: null,
    srcNotice: null,
    logs: [],
    log: function (msg, level) { sandbox.logs.push({ msg, level }); },
    fetch: async () => { throw new Error("fetch stub not set"); },
    AbortController,
    URL,
    setTimeout,
    clearTimeout,
    console,
  };
  const pieces = [
    extractFunction(src, "carrierTagOf"),
    extractFunction(src, "isIPv4"),
    extractFunction(src, "jsonPoolItems"),
    extractBlock(src, PARSE_START, PARSE_END),
    extractArrayVar(src, "CF_IPS6_CIDRS"),
    extractFunction(src, "ipInCidr"),
    extractFunction(src, "ipv6ToHex"),
    extractFunction(src, "ipv6InCidr"),
    extractFunction(src, "isTrueCfIp"),
    extractFunction(src, "ipToInt"),
    extractFunction(src, "intToIp"),
    extractFunction(src, "expandCidr"),
    extractFunction(src, "addToPool"),
    extractArrayVar(src, "QUALITY_SOURCES"),
    extractVar(src, "QUALITY_UPSTREAM_GROUPS"),
    extractFunction(src, "qualityUpstreamOf"),
    extractVar(src, "CSV_COLO_REGION"),
    extractVar(src, "CSV_NET_CARRIER"),
    extractFunction(src, "csvSplitLine"),
    extractFunction(src, "parseIpPoolCsv"),
    extractStringVar(src, "LIAOWAN_URL"),
    extractStringVar(src, "Y6_BEST_URL"),
    extractStringVar(src, "Y6_MOBILE_URL"),
    extractStringVar(src, "Y6_CERNET_URL"),
    extractStringVar(src, "Y6_POOL_URL"),
    extractFunction(src, "sleep"),
    extractFunction(src, "outboundUrlError"),
    extractFunction(src, "fetchWithTimeout"),
    extractFunction(src, "fetchWithRetry"),
    extractFunction(src, "fetchChain"),
    extractFunction(src, "ghMirror"),
    extractFunction(src, "fetchQualitySource"),
  ];
  vm.createContext(sandbox);
  sandbox.detectRegion = () => null;
  sandbox.lineRegionHint = () => null;
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

const D = loadParser(rendererScript); /* 桌面渲染器 */
const W = loadParser(webScript);      /* 网页版 v33 */

/* ================= ① 嵌入式 IPv4-mapped IPv6 拦截（用户定口径） ================= */

const MAPPED_CASES = [
  ["::ffff:1.2.3.4", "裸 IPv4-mapped"],
  ["[::ffff:1.2.3.4]", "方括号"],
  ["[::ffff:1.2.3.4]:443", "方括号 + 端口"],
  ["[::ffff:1.2.3.4]:2053#HK", "方括号 + 端口 + 标注"],
  ["::ffff:1.2.3.4#CMCC", "裸写 + 标注"],
  ["::1.2.3.4", "IPv4-compatible 写法"],
  ["::FFFF:1.2.3.4", "大写十六进制"],
];

test("1.3.12 桌面 parsePoolText：::ffff:1.2.3.4 这类写法一律拦截，不计进池、计 invalid + invalidV6", () => {
  for (const [line, label] of MAPPED_CASES) {
    const r = D.parsePoolText(line);
    assert.equal(r.entries.length, 0, label + " 不应进池：" + JSON.stringify(r.entries));
    assert.equal(r.invalid, 1, label + " 应计 1 个无效");
    assert.equal(r.invalidV6, 1, label + " 应计 1 个 invalidV6");
    assert.ok(!r.entries.some((e) => e.ip === "1.2.3.4"), label + " 绝不能抠出尾巴 1.2.3.4");
  }
});

test("1.3.12 网页版 v33 parsePoolText：同一批写法同口径拦截（不留 v4 子串回退的口子）", () => {
  for (const [line, label] of MAPPED_CASES) {
    const r = W.parsePoolText(line);
    assert.equal(r.entries.length, 0, label + " 不应进池：" + JSON.stringify(r.entries));
    assert.equal(r.invalid, 1, label + " 应计 1 个无效");
    assert.equal(r.invalidV6, 1, label + " 应计 1 个 invalidV6");
  }
});

test("1.3.12 嵌入式写法不影响正常候选：同一份文本里的真 v4 / 真 v6 照常进池", () => {
  const text = [
    "104.18.39.241:443#CleanIP优选 | 电信 | 48ms",
    "::ffff:1.2.3.4",
    "2606:4700::1",
    "[2606:4700:a8::c6:7c88:9c3a]:2053#CMCC",
    "::ffff:8.8.8.8#移动",
  ].join("\n");
  for (const [label, R] of [["桌面", D], ["网页版 v33", W]]) {
    const r = R.parsePoolText(text);
    const ips = Array.from(r.entries, (e) => e.ip);
    assert.deepEqual(ips, ["104.18.39.241", "2606:4700::1", "2606:4700:a8::c6:7c88:9c3a"], label + " 正常候选应照常进池");
    assert.equal(r.invalid, 2, label + " 两条嵌入式写法记无效");
    assert.equal(r.invalidV6, 2, label + " 两条嵌入式写法记 invalidV6");
    assert.ok(!ips.includes("1.2.3.4") && !ips.includes("8.8.8.8"), label + " 绝不能出现被抠出来的 v4");
  }
});

test("1.3.12 JSON 里的 ::ffff: 写法同样记 invalidV6，不会被当成地址", () => {
  for (const [label, R] of [["桌面", D], ["网页版 v33", W]]) {
    const r = R.parsePoolText('{"ip":"::ffff:1.2.3.4","country":"HK"}');
    assert.equal(r.entries.length, 0, label + " JSON 里的嵌入式写法不应进池");
    assert.equal(r.invalidV6, 1, label + " 应记 invalidV6");
  }
});

test("1.3.12 isIPv4MappedV6 只在「:: 后面跟 v4 点分」时成立，普通地址不误伤", () => {
  for (const [label, R] of [["桌面", D], ["网页版 v33", W]]) {
    assert.equal(R.isIPv4MappedV6("::ffff:1.2.3.4"), true, label);
    assert.equal(R.isIPv4MappedV6("[::ffff:1.2.3.4]:443"), true, label);
    assert.equal(R.isIPv4MappedV6("1.2.3.4"), false, label);
    assert.equal(R.isIPv4MappedV6("2606:4700::1"), false, label);
    assert.equal(R.isIPv4MappedV6("104.18.39.241:443"), false, label);
    assert.equal(R.isIPv4MappedV6(""), false, label);
    /* 1.3.13 补丁：全写形式同样拦截（正则要求行首 :: 拦不住它） */
    assert.equal(R.isIPv4MappedV6("0:0:0:0:0:ffff:1.2.3.4"), true, label + " 全写 mapped");
    assert.equal(R.isIPv4MappedV6("[0:0:0:0:0:ffff:1.2.3.4]:443"), true, label + " 全写 + 端口");
    assert.equal(R.isIPv4MappedV6("0:0:0:0:0:0:1.2.3.4"), true, label + " 全写 compatible");
    assert.equal(R.isIPv4MappedV6("0:0:0:0:0:FFFF:1.2.3.4"), true, label + " 全写大写");
    /* 十六进制全写是合法 v6（没有点分尾巴），不拦截 */
    assert.equal(R.isIPv4MappedV6("0:0:0:0:0:ffff:0102:0304"), false, label + " 十六进制全写不拦截");
  }
});

test("1.3.13 补丁：全写形式的 IPv4-mapped / compatible 写法同样拦截（0:0:0:0:0:ffff:1.2.3.4）", () => {
  const cases = [
    ["0:0:0:0:0:ffff:1.2.3.4", "裸全写 mapped"],
    ["[0:0:0:0:0:ffff:1.2.3.4]:443", "全写 + 方括号 + 端口"],
    ["0:0:0:0:0:0:1.2.3.4", "全写 compatible"],
    ["0:0:0:0:0:FFFF:1.2.3.4", "全写大写十六进制"],
    ["0:0:0:0:0:ffff:1.2.3.4#CMCC", "全写 + 标注"],
  ];
  for (const [line, label] of cases) {
    for (const [side, R] of [["桌面", D], ["网页版", W]]) {
      const r = R.parsePoolText(line);
      assert.equal(r.entries.length, 0, side + " " + label + " 不应进池：" + JSON.stringify(r.entries));
      assert.equal(r.invalid, 1, side + " " + label + " 应计 1 个无效");
      assert.equal(r.invalidV6, 1, side + " " + label + " 应计 1 个 invalidV6");
      assert.ok(!r.entries.some((e) => e.ip === "1.2.3.4"), side + " " + label + " 绝不能抠出尾巴 1.2.3.4");
    }
  }
});

test("1.3.13 补丁：JSONL 行内 JSON 的坏 ip 不得落到 token 循环（::ffff: 尾巴不进池）", () => {
  for (const [label, R] of [["桌面", D], ["网页版", W]]) {
    const r = R.parsePoolText('{"ip":"::ffff:1.2.3.4"}\n104.18.39.241');
    assert.deepEqual(Array.from(r.entries, (e) => e.ip), ["104.18.39.241"], label + " 只有真 v4 进池");
    assert.equal(r.invalid, 1, label + " 坏 JSON 行计无效");
    assert.equal(r.invalidV6, 1, label + " 坏 JSON 行计 invalidV6");
    const r2 = R.parsePoolText('{"ip": "::ffff:1.2.3.4"}\n104.18.39.241');
    assert.deepEqual(Array.from(r2.entries, (e) => e.ip), ["104.18.39.241"], label + " 带空格的 JSON 行同样拦截");
    const r3 = R.parsePoolText('{"ip":"104.18.39.241","country":"HK"}\n{"ip":"::ffff:1.2.3.4"}\n2606:4700::1');
    assert.deepEqual(Array.from(r3.entries, (e) => e.ip), ["104.18.39.241", "2606:4700::1"], label + " 好 JSON 行照常进池");
    assert.equal(r3.invalidV6, 1, label + " 坏 JSON 行计 invalidV6");
  }
});

test("1.3.13 补丁：十六进制全写是合法 v6，照常进池（不误伤）", () => {
  for (const [label, R] of [["桌面", D], ["网页版", W]]) {
    const r = R.parsePoolText("0:0:0:0:0:ffff:0102:0304");
    assert.deepEqual(Array.from(r.entries, (e) => e.ip), ["::ffff:102:304"], label + " 十六进制全写是合法 v6");
    assert.equal(r.invalid, 0, label + " 不计无效");
  }
});

test("1.3.13 补丁：粘贴 172.64.229.0/32 不得把 .0 送进池（粘贴路径走 addToPool 兜底）", () => {
  assert.ok(rendererScript.includes('addToPool(entries, "paste")'), "桌面粘贴路径必须走 addToPool");
  assert.ok(webScript.includes('addToPool(entries, "paste")'), "网页版粘贴路径必须走 addToPool");
  for (const [label, R] of [["桌面", D], ["网页版", W]]) {
    assert.deepEqual(Array.from(R.expandCidr("172.64.229.0/32", 10)), ["172.64.229.0"], label + " /32 展开就是 .0 本身");
    R.pool.clear(); R.srcOfIp.clear();
    const r0 = R.addToPool([{ ip: "172.64.229.0", region: null, port: null, carrier: null }], "paste");
    assert.equal(r0.netZero, 1, label + " .0 应被 addToPool 兜住");
    assert.equal(r0.added, 0, label + " .0 不应进池");
    assert.equal(R.pool.size, 0, label + " 池子应为空");
    const r1 = R.addToPool([{ ip: "172.64.229.1", region: "SG", port: null, carrier: null }], "paste");
    assert.equal(r1.added, 1, label + " 正常地址照常进池");
    assert.equal(R.pool.size, 1, label + " 池子应有 1 条");
    R.pool.clear(); R.srcOfIp.clear();
  }
});

/* ================= ② P3-1：reachedTarget 已清理 ================= */

test("1.3.12 P3-1：tracehunt 两份副本都不再有 reachedTarget，recordRow 仍保留 lastMs / 备注", () => {
  const a = fs.readFileSync(HUNT_JS, "utf8");
  const b = fs.readFileSync(HUNT_RENDERER_JS, "utf8");
  assert.equal(a, b, "tracehunt.js 两份副本必须逐字节一致");
  assert.ok(!a.includes("reachedTarget"), "recordRow 的 reachedTarget 应已删除");
  const HUNT = require("../tracehunt");
  const row = HUNT.recordRow("162.159.128.34", {
    ok: true, target: "162.159.128.34",
    hops: [{ idx: 1, ip: "192.168.1.1", ms: 2 }, { idx: 2, ip: "162.159.128.34", ms: 20.5 }],
    ruleC: null,
  }, { line: "联通", period: "晚高峰" });
  assert.equal(row.lastMs, "20.5");
  assert.equal("reachedTarget" in row, false);
});

/* ================= ③ P3：yilovezy 空源 200 按失败 ================= */

function mockFetch(bodies) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    for (const key of Object.keys(bodies)) {
      if (url.includes(key)) {
        const b = bodies[key];
        if (b === null) return { ok: false, status: 404, text: async () => "" };
        return { ok: true, text: async () => b };
      }
    }
    return { ok: false, status: 404, text: async () => "" };
  };
  impl.calls = calls;
  return impl;
}

const EMPTY_BODIES = {
  "yilovezy/cf-best-ipv6/main/best_ips.txt": "",
  "yilovezy/cf-best-ipv6/main/mobile_ips.txt": "\n\n",
  "yilovezy/cf-best-ipv6/main/cernet_ips.txt": "   \n",
  "yilovezy/cf-best-ipv6/main/ip_pool.csv": "",
};

test("1.3.12 P3：yilovezy 四个文件都 200 但 0 条有效 → 两侧都按失败抛错（不静默记「获得 0 个」）", async () => {
  for (const [label, R] of [["桌面", D], ["网页版 v33", W]]) {
    R.fetch = mockFetch(EMPTY_BODIES);
    await assert.rejects(() => R.fetchQualitySource("yilovezy"), /有效条目为 0/, label + " 应抛错");
    await assert.rejects(() => R.fetchQualitySource("yilovezy"), /四个文件均返回 200/, label + " 错误信息要点明 200");
  }
});

test("1.3.12 P3：yilovezy 四个文件全 404 仍报「全部拉取失败」（旧口径不回归）", async () => {
  const dead = {
    "yilovezy/cf-best-ipv6/main/best_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/mobile_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/cernet_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/ip_pool.csv": null,
  };
  for (const [label, R] of [["桌面", D], ["网页版 v33", W]]) {
    R.fetch = mockFetch(dead);
    await assert.rejects(() => R.fetchQualitySource("yilovezy"), /四个文件全部拉取失败/, label);
  }
});

test("1.3.12 P3：yilovezy 有数据时照常合并（表头不进池、v6 与 CSV 都收）", async () => {
  const bodies = {
    "yilovezy/cf-best-ipv6/main/best_ips.txt": "172.67.70.191:443#EDU-v4-HKG-14.9MB\n",
    "yilovezy/cf-best-ipv6/main/mobile_ips.txt": "2606:4700:10:ec6f:36c1:5388:43e2:1004\n",
    "yilovezy/cf-best-ipv6/main/cernet_ips.txt": "2606:4700:a8::c6:7c88:9c3a\n",
    "yilovezy/cf-best-ipv6/main/ip_pool.csv": "\uFEFF\"IP\",\"Family\",\"Network\",\"Latency\",\"Speed\",\"Colo\",\"FirstSeen\",\"LastSeen\",\"Hits\"\n" +
      "\"2606:4700:a8:b2d8:7e2f:ff3e:b478:7315\",\"v6\",\"mobile\",\"38.2\",\"14.1\",\"HKG\",\"\",\"\",\"3\"\n" +
      "\"172.64.95.159\",\"v4\",\"cernet\",\"66.24\",\"14.06\",\"HKG\",\"\",\"\",\"1\"\n",
  };
  for (const [label, R] of [["桌面", D], ["网页版 v33", W]]) {
    R.fetch = mockFetch(bodies);
    const r = await R.fetchQualitySource("yilovezy");
    const ips = r.entries.map((e) => e.ip);
    assert.ok(ips.includes("172.67.70.191"), label);
    assert.ok(ips.includes("2606:4700:10:ec6f:36c1:5388:43e2:1004"), label);
    assert.ok(ips.includes("2606:4700:a8:b2d8:7e2f:ff3e:b478:7315"), label);
    assert.ok(ips.includes("172.64.95.159"), label);
    assert.ok(!ips.includes("IP"), label + " 表头不能进池");
  }
});

/* ================= ④ CF_IPS6_CIDRS 快照可见性 ================= */

test("1.3.12 fetchQualityLive 日志：打 IPv6 段快照日期与段数，v6 被段过滤时另记提示", () => {
  for (const [label, html, script] of [["桌面", rendererHtml, rendererScript], ["网页版 v33", webHtml, webScript]]) {
    assert.ok(script.includes('var CF_IPS6_SNAPSHOT_AT = "2026-12-05";'), label + " 缺快照日期常量");
    const live = extractFunction(script, "fetchQualityLive");
    assert.ok(/IPv6 官方段快照 "\+CF_IPS6_SNAPSHOT_AT\+"（"\+CF_IPS6_CIDRS\.length\+" 段）/.test(live),
      label + " fetchQualityLive 应打印快照日期与段数");
    assert.ok(live.includes("全部不在已知"), label + " 缺「v6 全部被筛掉」提示");
    assert.ok(live.includes("段外"), label + " 缺「部分 v6 被筛掉」提示");
    assert.ok(html.includes("CF_IPS6_CIDRS"), label + " 文件里应有 CF_IPS6_CIDRS");
  }
});

test("1.3.12 CF_IPS6_CIDRS：7 段官方 ips-v6 快照，两侧逐字一致", () => {
  const desk = extractArrayVar(rendererScript, "CF_IPS6_CIDRS");
  const web = extractArrayVar(webScript, "CF_IPS6_CIDRS");
  assert.equal(desk, web, "桌面与网页版的 v6 段表必须一致");
  assert.deepEqual(Array.from(D.CF_IPS6_CIDRS), [
    "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32",
    "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
  ]);
});

/* ================= ⑤ 网页版 v33 同步 ================= */

test("网页版 v33：IPv6 解析器已完整同步（[v6]:端口#标注 / 裸 v6 / 规范化去重 / 方括号 IPv4）", () => {
  const r = W.parsePoolText([
    "[2606:4700::1]:443#EDU-v6-HKG",
    "[2606:4700:10::2]:2053#CMCC",
    "2606:4700:0000:0000:0000:0000:0000:0001", /* = 2606:4700::1，展开写法应与压缩写法去重 */
    "[104.18.39.241]:8443#HK",
  ].join("\n"));
  const byIp = Object.fromEntries(r.entries.map((e) => [e.ip, e]));
  assert.equal(r.entries.length, 3, "展开写法的 v6 与压缩写法应去重成一条");
  assert.equal(byIp["2606:4700::1"].port, 443);
  assert.equal(byIp["2606:4700:10::2"].port, 2053);
  assert.equal(byIp["2606:4700:10::2"].carrier, "CMCC");
  assert.equal(byIp["104.18.39.241"].port, 8443);
  assert.equal(r.invalid, 0);
  assert.equal(r.invalidV6, 0);
});

test("网页版 v33：isTrueCfIp 认官方 v6 段，ipv6InCidr 的 /29 上下界按位比较", () => {
  assert.equal(W.isTrueCfIp("2606:4700::1"), true);
  assert.equal(W.isTrueCfIp("2400:cb00:1::1"), true);
  assert.equal(W.isTrueCfIp("2a06:98c0::1"), true);
  assert.equal(W.isTrueCfIp("2001:4860:4860::8888"), false);
  assert.equal(W.isTrueCfIp("2400:cb01::1"), false);
  /* /29 覆盖 2a06:98c0 – 2a06:98c7：上界内、下界外各打一发 */
  assert.equal(W.ipv6InCidr("2a06:98c7:ffff::1", "2a06:98c0::/29"), true);
  assert.equal(W.ipv6InCidr("2a06:98bf::1", "2a06:98c0::/29"), false, "/29 的下界外侧必须判假");
  assert.equal(W.ipv6InCidr("2a06:98c8::1", "2a06:98c0::/29"), false);
  assert.equal(W.ipv6InCidr("not-an-ip", "2a06:98c0::/29"), false);
});

test("网页版 v33：拼 URL 用 urlHostOf 包方括号（浏览器探测 + vless/trojan 节点链接）", () => {
  assert.equal(W.urlHostOf("2606:4700::1"), "[2606:4700::1]");
  assert.equal(W.urlHostOf("104.18.39.241"), "104.18.39.241");
  const probe = extractFunction(webScript, "probeOnce");
  assert.ok(probe.includes('"https://"+urlHostOf(ip)'), "浏览器探测要给 v6 包方括号");
  assert.ok(probe.includes("probePort"), "浏览器探测要按解析出的端口拼 URL");
  const links = extractFunction(webScript, "buildNodeLinks");
  assert.ok(links.includes("urlHostOf(r.ip)"), "节点链接里的地址段要给 v6 包方括号");
});

test("网页版 v33：补回 v32 缺失的 normalizePort / resolveProbePort（否则「开始优选」直接 ReferenceError）", () => {
  for (const name of ["normalizePort", "resolveProbePort"]) {
    assert.ok(new RegExp("function " + name + "\\s*\\(").test(webScript), "网页版缺 " + name + " 定义");
  }
  const sb = { console };
  vm.createContext(sb);
  vm.runInContext([extractFunction(webScript, "normalizePort"), extractFunction(webScript, "resolveProbePort")].join("\n"), sb);
  assert.equal(sb.resolveProbePort({ ip: "1.1.1.1", port: 2053 }, 8443), 2053, "条目自带端口优先");
  assert.equal(sb.resolveProbePort({ ip: "1.1.1.1" }, 8443), 8443, "没自带端口用探测端口");
  assert.equal(sb.resolveProbePort({ ip: "1.1.1.1" }, 0), 443, "都没有按 443");
  /* 调用点确实在用（v32 已有调用，这次补的是定义） */
  assert.ok(webScript.includes("resolveProbePort(entry, pf)"));
});

test("网页版 v33：优质源前 7 个（liaowan / yilovezy 在其中），源总数跟随清单，地址常量是真地址", () => {
  const keys = Array.from(W.QUALITY_SOURCES).map((s) => s.key);
  /* 1.3.13（v34）：19 个源；1.3.15 起 joname1 v6 移除 → 18 个；1.3.11 的 7 个仍在其位，
     完整清单由 v1313 / v1315 测试锁定 */
  assert.equal(keys.length, 18);
  assert.deepEqual(keys.slice(0, 7), ["dustinwin", "wetest", "cfyes", "vps789", "cf090227", "liaowan", "yilovezy"]);
  assert.equal(W.LIAOWAN_URL, "https://raw.githubusercontent.com/liaowan001/cf-best-ip/main/%E4%B8%89%E7%BD%91%E4%BC%98%E9%80%89.txt");
  assert.equal(W.Y6_POOL_URL, "https://raw.githubusercontent.com/yilovezy/cf-best-ipv6/main/ip_pool.csv");
  assert.ok(webHtml.includes("三网优选 liaowan001"));
  assert.ok(webHtml.includes("CF 优选 v6 yilovezy"));
  assert.ok(webHtml.includes("加上 18 个分运营商实时源"), "卡面文案要写 18 个实时源");
});

test("网页版 v33：liaowan 行文本与 ip_pool.csv 都能解析（含分线标签与 Colo→地区）", async () => {
  W.fetch = mockFetch({
    "liaowan001/cf-best-ip": "104.18.39.241:443#CleanIP优选 | 电信 | 48ms\n172.64.229.41:443#CleanIP优选 | 全网 | 52ms\n",
    "yilovezy/cf-best-ipv6/main/best_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/mobile_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/cernet_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/ip_pool.csv": null,
  });
  const lw = await W.fetchQualitySource("liaowan");
  assert.equal(lw.entries.length, 2);
  assert.equal(lw.entries[0].port, 443);
  assert.equal(lw.entries[0].carrier, "CTCC");
  assert.equal(lw.entries[1].carrier, null);
  const csv = W.parseIpPoolCsv("\uFEFF\"IP\",\"Family\",\"Network\",\"Latency\",\"Speed\",\"Colo\",\"FirstSeen\",\"LastSeen\",\"Hits\"\n" +
    "\"2606:4700:a8::c6:7c88:9c3a\",\"v6\",\"mobile\",\"38.2\",\"14.1\",\"HKG\",\"\",\"\",\"3\"\n");
  assert.equal(csv.entries.length, 1);
  assert.equal(csv.entries[0].ip, "2606:4700:a8::c6:7c88:9c3a");
  assert.equal(csv.entries[0].region, "HK");
  assert.equal(csv.entries[0].carrier, "CMCC");
});

test("网页版 v33：资产 / 边缘池 / 手填 IP / FOFA 都不再按 isIPv4 一刀切", () => {
  for (const frag of [
    'typeof a.ip==="string" && normalizeIpAny(a.ip)',
    'typeof e.ip==="string" && normalizeIpAny(e.ip)',
    'if(!normalizeIpAny(ip)){ err.textContent="IP 写法不对',
    "var ip=normalizeIpAny(String(row[0]||\"\").trim());",
  ]) {
    assert.ok(webScript.includes(frag), "网页版缺：" + frag);
  }
});

/* ================= ⑥ 版本与发版纪律 ================= */

test("版本号：桌面 1.3.16 / 网页版 v37 / 安卓 1.3.4（versionCode 8）", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  for (const p of [RENDERER, ROOT_HTML]) {
    assert.ok(fs.readFileSync(p, "utf8").includes(VH.badge), p + " 徽标未升");
  }
  assert.ok(webHtml.includes(VH.webTitle));
  assert.ok(webHtml.includes(VH.webBadgeSpan));
  assert.ok(fs.readFileSync(README, "utf8").includes("v1.3.12"));
  assert.ok(fs.readFileSync(SYNC_RULES, "utf8").includes("桌面版 1.3.12"));
  const gradle = fs.readFileSync(ANDROID_GRADLE, "utf8");
  assert.match(gradle, new RegExp("versionCode " + VH.androidVersionCode));
  assert.ok(gradle.includes('versionName "' + VH.androidVersion + '"'));
  assert.equal(JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8")).version, VH.androidVersion);
});

test("发版纪律：updates.json 不提前写未发版版本（只断言不变量，不锁死已发版版本）", () => {
  const up = JSON.parse(fs.readFileSync(UPDATES, "utf8"));
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  const desktop = JSON.parse(fs.readFileSync(PKG, "utf8")).version;
  assert.match(up.windows.version, /^\d+\.\d+\.\d+$/);
  assert.ok(cmp(up.windows.version, desktop) <= 0, "清单 windows 不能超前于桌面版 package.json");
  assert.ok(up.windows.downloadUrl.endsWith("youxuan-desktop-" + up.windows.version + "-portable.exe"));
  assert.match(up.windows.sha256, /^[0-9a-f]{64}$/);
  const android = JSON.parse(fs.readFileSync(ANDROID_PKG, "utf8")).version;
  assert.match(up.android.version, /^\d+\.\d+\.\d+$/);
  assert.ok(cmp(up.android.version, android) <= 0, "清单 android 不能超前于 android-app/package.json");
  assert.ok(up.android.downloadUrl.match(new RegExp("youxuan-android-" + up.android.version.replace(/\./g,"\\.") + "-(?:release|debug)\\.apk$")));
});

test("两份 index.html 逐字节一致（SYNC-RULES）；安卓 www 与 assets 已按新徽标同步", () => {
  assert.equal(fs.readFileSync(RENDERER, "utf8"), fs.readFileSync(ROOT_HTML, "utf8"));
  for (const p of [ANDROID_WWW, ANDROID_ASSETS]) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes(VH.badge), p + " 未同步新徽标");
    assert.ok(html.includes("function isIPv4MappedV6"), p + " 未同步 1.3.12 拦截");
    assert.ok(!html.includes('id="yxRouteBar"'), p + " 安卓副本不应带桌面专属路由面板");
  }
});

test("工作流正本头部：通用 + 当前口径写明，发版前覆盖要求写明", () => {
  const w = fs.readFileSync(WORKFLOW_MIRROR, "utf8");
  const head = w.split("\n").slice(0, 12).join("\n");
  const desktop = JSON.parse(fs.readFileSync(PKG, "utf8")).version;
  const webM = fs.readFileSync(WEB_HTML, "utf8").match(/<title>在线优选静态版 v(\d+)<\/title>/);
  assert.ok(webM, "网页标题未找到版本号");
  const android = fs.readFileSync(ANDROID_GRADLE, "utf8").match(/versionName "([\d.]+)"/)[1];
  assert.ok(head.includes("当前口径：" + desktop + "（网页版 v" + webM[1] + " / 安卓 " + android + "）"), "头部应写明当前口径（桌面/网页/安卓三端联动，不锁死版本号）");
  assert.ok(head.includes("推 v* 标签前"), "要写清发版前需覆盖到 .github/workflows");
  assert.ok(!/1\.3\.8/.test(head), "头部不应残留旧版本说明");
});

test("package.json 的 test 脚本已收录本文件", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  assert.ok(pkg.scripts.test.includes("test/v1312-review.test.js"), "test 脚本未补 v1312");
});
