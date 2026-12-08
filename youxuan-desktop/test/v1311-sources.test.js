/**
 * test/v1311-sources.test.js — 桌面版 1.3.11：IPv6 方括号解析 + v5 两个新数据源
 *
 * 覆盖：
 *  ① IPv6 写法（[2606:4700::1]:443#标注 / [2606:4700::1]#标注 / 2606:4700::1#标注 /
 *     裸 IPv6 / 大写与展开写法去重 / 方括号 IPv4 / 写坏的 v6 记 invalidV6）；
 *  ② ip_pool.csv（yilovezy）解析：BOM、带引号字段、表头不当 IP、Colo→地区、Network→分线；
 *  ③ fetchQualitySource("liaowan" / "yilovezy")：真实样本正文解析、单文件失败不中断、
 *     全失败才抛错；
 *  ④ isTrueCfIp 的 IPv6 分支（官方 ips-v6 快照：2606:4700/32 真、2001:4860/32 假、
 *     /29 前缀的位比较边界）；
 *  ⑤ 接线：优质源列表 7 个、卡片文案、IPv6 拼 URL 带方括号（probe / 节点链接）；
 *  ⑥ 版本与发版纪律：1.3.11、updates.json 的 windows 版本只断言不变量（不锁死版本）。
 * 渲染器函数从交付文件原样抽出（与 v26v27 / v29 同一套路），全离线。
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
const PKG_PATH = path.join(ROOT, "package.json");
const LOCK_PATH = path.join(ROOT, "package-lock.json");
const README_PATH = path.join(ROOT, "README.md");
const SYNC_PATH = path.join(ROOT, "SYNC-RULES.md");
const UPDATES_PATH = path.join(ROOT, "updates.json");

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];

/* ---------------- 抽取工具（与既有用例一致） ---------------- */

function extractFunction(src, name) {
  const re = new RegExp("function " + name + "\\s*\\(");
  const m = re.exec(src);
  assert.ok(m, "function " + name + " not found in renderer");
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
  assert.ok(m, "var " + name + " not found in renderer");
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
  assert.ok(m, "var " + name + " not found in renderer");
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
function extractBlock(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  assert.ok(a >= 0, "block start not found: " + startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(b > a, "block end not found: " + endMarker);
  return src.slice(a, b + endMarker.length);
}
function extractStringVar(src, name) {
  const m = src.match(new RegExp('var ' + name + ' = "[^"]*";'));
  assert.ok(m, "var " + name + " not found in renderer");
  return m[0];
}

/* ---------------- 沙箱 ---------------- */

function loadRenderer() {
  const sandbox = {
    window: {},
    pool: new Map(),
    srcOfIp: new Map(),
    srcStats: {},
    cfState: { cidrs: null, fetchedAt: null, loading: false, error: false },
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
  sandbox.window = sandbox.window;
  const pieces = [
    extractVar(rendererScript, "CARRIER_TAG_INFO"),
    extractFunction(rendererScript, "carrierTagOf"),
    extractFunction(rendererScript, "isIPv4"),
    extractFunction(rendererScript, "jsonPoolItems"),
    /* 1.3.11：v6 helper 就在解析块里（块首注释到 parsePoolText 的 return） */
    extractBlock(rendererScript,
      "/* 解析列表文本：纯 IP、IP:端口#地区、CIDR 段、中文名",
      "  return {entries:entries, cidrs:cidrs, invalid:invalid, invalidV6:invalidV6, netZero:netZero};\n}"),
    extractArrayVar(rendererScript, "CF_IPS6_CIDRS"),
    extractFunction(rendererScript, "ipInCidr"),
    extractFunction(rendererScript, "ipv6ToHex"),
    extractFunction(rendererScript, "ipv6InCidr"),
    extractFunction(rendererScript, "isTrueCfIp"),
    extractArrayVar(rendererScript, "QUALITY_SOURCES"),
    extractVar(rendererScript, "QUALITY_UPSTREAM_GROUPS"),
    extractFunction(rendererScript, "qualityUpstreamOf"),
    extractVar(rendererScript, "CSV_COLO_REGION"),
    extractVar(rendererScript, "CSV_NET_CARRIER"),
    extractFunction(rendererScript, "csvSplitLine"),
    extractFunction(rendererScript, "parseIpPoolCsv"),
    extractStringVar(rendererScript, "LIAOWAN_URL"),
    extractStringVar(rendererScript, "Y6_BEST_URL"),
    extractStringVar(rendererScript, "Y6_MOBILE_URL"),
    extractStringVar(rendererScript, "Y6_CERNET_URL"),
    extractStringVar(rendererScript, "Y6_POOL_URL"),
    extractFunction(rendererScript, "sleep"),
    extractFunction(rendererScript, "outboundUrlError"),
    extractFunction(rendererScript, "fetchWithTimeout"),
    extractFunction(rendererScript, "fetchWithRetry"),
    extractFunction(rendererScript, "fetchChain"),
    extractFunction(rendererScript, "ghMirror"),
    extractFunction(rendererScript, "fetchQualitySource"),
  ];
  vm.createContext(sandbox);
  sandbox.detectRegion = () => null;
  sandbox.lineRegionHint = () => null;
  vm.runInContext(pieces.join("\n"), sandbox);
  return sandbox;
}

const R = loadRenderer();

function loadRendererWithRegion() {
  /* 地区识别用真实现太沉，这里只测 v6 通路的 port/tag/carrier，地区用桩 */
  return R;
}

/* ================= ① IPv6 写法解析 ================= */

test("1.3.11 parsePoolText：[IPv6]:端口#标注 剥掉方括号、取端口与标注", () => {
  const r = R.parsePoolText("[2606:4700::1]:443#EDU-v6-HKG\n[2606:4700:10::2]:2053#CMCC");
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].ip, "2606:4700::1");
  assert.equal(r.entries[0].port, 443);
  assert.equal(r.entries[1].ip, "2606:4700:10::2");
  assert.equal(r.entries[1].port, 2053);
  assert.equal(r.entries[1].carrier, "CMCC");
  assert.equal(r.invalid, 0);
  assert.equal(r.invalidV6, 0);
});

test("1.3.11 parsePoolText：[IPv6]#标注 与 裸 IPv6#标注 都不带端口（端口留 null = 探测默认 443）", () => {
  const r = R.parsePoolText("[2606:4700:a8::c6:7c88:9c3a]#标注\n2606:4700:a8::bc09:3209:ebd2#电信");
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].ip, "2606:4700:a8::c6:7c88:9c3a");
  assert.equal(r.entries[0].port, null);
  assert.equal(r.entries[1].ip, "2606:4700:a8::bc09:3209:ebd2");
  assert.equal(r.entries[1].port, null);
  assert.equal(r.entries[1].carrier, "CTCC");
});

test("1.3.11 parsePoolText：大写 / 展开写法规范成同一串（去重靠规范化后的地址）", () => {
  const r = R.parsePoolText([
    "2606:4700:0010:0000:0000:0000:0000:0001",
    "[2606:4700:10::1]#A",
    "2606:4700:10::1",
  ].join("\n"));
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].ip, "2606:4700:10::1");
});

test("1.3.11 parsePoolText：[IPv4]:端口 这种方括号写法也认（订阅里偶尔出现）", () => {
  const r = R.parsePoolText("[104.18.39.241]:8443#HK\n104.19.58.4:443");
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[0].ip, "104.18.39.241");
  assert.equal(r.entries[0].port, 8443);
  assert.equal(r.entries[1].ip, "104.19.58.4");
  assert.equal(r.entries[1].port, 443);
});

test("1.3.11 parsePoolText：写坏的 v6 仍记 invalidV6（半截方括号 / 缺组 / v6 CIDR），时间串不算", () => {
  const r = R.parsePoolText([
    "[2606:4700::1",                              /* 半截方括号 */
    "[2400:cb00]",                                /* 方括号里缺组 */
    "2606:4700::/32",                             /* v6 CIDR 不当地址收 */
    "2606:4700:abcd:1:2:3",                       /* 只有 6 组、又没有 ::，缺组 */
    "12:30:45",                                   /* 时间串不算 IPv6 */
    "104.18.39.241:443#CleanIP优选 | 电信 | 48ms",
  ].join("\n"));
  assert.equal(r.entries.length, 1);
  assert.equal(r.entries[0].port, 443);
  assert.equal(r.entries[0].carrier, "CTCC"); /* 行里的「电信」进了分线标签 */
  assert.equal(r.invalidV6, 4);
  assert.equal(r.invalid, 4);
});

test("1.3.11 parsePoolText：IPv6 行不再被当成「无效」吞掉（旧 N7 口径的回归）", () => {
  const r = R.parsePoolText("2606:4700:130:0:5f:ace3:9a56:8606\n2606:4700:10:ec6f:36c1:5388:43e2:1004");
  assert.equal(r.entries.length, 2);
  assert.equal(r.invalid, 0);
  assert.equal(r.invalidV6, 0);
});

/* ================= ② ip_pool.csv 解析 ================= */

const CSV_SAMPLE = "\uFEFF\"IP\",\"Family\",\"Network\",\"Latency\",\"Speed\",\"Colo\",\"FirstSeen\",\"LastSeen\",\"Hits\"\n" +
  "\"2606:4700:a8:b2d8:7e2f:ff3e:b478:7315\",\"v6\",\"cernet\",\"\",\"\",\"\",\"2026-10-20 10:30\",\"2026-10-20 10:30\",\"1\"\n" +
  "\"2606:4700:a8::c6:7c88:9c3a\",\"v6\",\"mobile\",\"38.2\",\"14.1\",\"HKG\",\"2026-10-20 11:00\",\"2026-10-20 11:00\",\"3\"\n" +
  "\"172.64.95.159\",\"v4\",\"cernet\",\"66.24\",\"14.06\",\"HKG\",\"2026-10-20 12:57\",\"2026-10-20 12:57\",\"1\"\n" +
  "\"172.64.95.159\",\"v4\",\"cernet\",\"66.24\",\"14.06\",\"HKG\",\"2026-10-20 12:57\",\"2026-10-20 12:57\",\"1\"\n" +
  "\"\",\"v6\",\"cernet\",\"\",\"\",\"\",\"\",\"\",\"\"\n" +
  "\"not-an-ip\",\"v4\",\"other\",\"\",\"\",\"\",\"\",\"\",\"\"\n" +
  /* 真实空行（上游 CSV 收尾常多一个换行）：必须跳过，不能拿空字符串去解析 */
  "\n";

test("1.3.11 parseIpPoolCsv：表头不当 IP、空行/坏行跳过，重复地址只留一条", () => {
  const r = R.parseIpPoolCsv(CSV_SAMPLE);
  assert.equal(r.entries.length, 3);
  assert.ok(!r.entries.some((e) => e.ip === "IP"), "表头不能被当成地址");
  assert.equal(r.entries.filter((e) => e.ip === "172.64.95.159").length, 1);
});

test("1.3.11 parseIpPoolCsv：Colo → 地区码、Network=mobile → CMCC 分线（cernet 不打三网标签）", () => {
  const r = R.parseIpPoolCsv(CSV_SAMPLE);
  const v6mobile = r.entries.find((e) => e.ip === "2606:4700:a8::c6:7c88:9c3a");
  assert.equal(v6mobile.region, "HK");
  assert.equal(v6mobile.carrier, "CMCC");
  const cernet = r.entries.find((e) => e.ip === "172.64.95.159");
  assert.equal(cernet.region, "HK");
  assert.equal(cernet.carrier, null);
});

test("1.3.11 csvSplitLine：带引号字段、字段内逗号、双引号转义", () => {
  /* 沙箱里返回的数组是 vm 自域的，先用 Array.from 转回本域再 deepEqual */
  assert.deepEqual(Array.from(R.csvSplitLine('"a,b","c""d",e')), ["a,b", 'c"d', "e"]);
});

/* ================= ③ 两个新源的拉取与解析 ================= */

const LIAOWAN_SAMPLE = [
  "104.18.39.241:443#CleanIP优选 | 电信 | 48ms",
  "172.64.229.41:443#CleanIP优选 | 电信 | 52ms",
  "104.17.187.172:443#CleanIP优选 | 移动 | 55ms",
  "172.64.229.26:443#CleanIP优选 | 全网 | 57ms",
].join("\n");

const Y6_BEST_SAMPLE = [
  "172.67.70.191:443#EDU-v4-HKG-14.9MB",
  "104.18.3.64:443#EDU-v4-HKG-13.9MB",
].join("\n");
const Y6_MOBILE_SAMPLE = [
  "2606:4700:10:ec6f:36c1:5388:43e2:1004",
  "2606:4700:10:eca0:911e:dca7:df45:d994",
].join("\n");
const Y6_CERNET_SAMPLE = [
  "2606:4700:a8:b2d8:7e2f:ff3e:b478:7315",
  "2606:4700:a8::c6:7c88:9c3a",
].join("\n");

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

test("1.3.11 fetchQualitySource(liaowan)：三网优选行文本解析出 4 个，端口 443，分线标签进池", async () => {
  R.fetch = mockFetch({ "liaowan001/cf-best-ip": LIAOWAN_SAMPLE });
  const r = await R.fetchQualitySource("liaowan");
  assert.equal(r.entries.length, 4);
  assert.equal(r.entries[0].ip, "104.18.39.241");
  assert.equal(r.entries[0].port, 443);
  assert.equal(r.entries[0].carrier, "CTCC");
  assert.equal(r.entries[2].carrier, "CMCC");
  assert.equal(r.entries[3].carrier, null); /* 全网不打三网标签 */
  assert.equal(r.invalid, 0);
});

test("1.3.11 fetchQualitySource(yilovezy)：v4 行文本 + 两个 v6 列表 + ip_pool.csv 全并上，表头不进池", async () => {
  R.fetch = mockFetch({
    "yilovezy/cf-best-ipv6/main/best_ips.txt": Y6_BEST_SAMPLE,
    "yilovezy/cf-best-ipv6/main/mobile_ips.txt": Y6_MOBILE_SAMPLE,
    "yilovezy/cf-best-ipv6/main/cernet_ips.txt": Y6_CERNET_SAMPLE,
    "yilovezy/cf-best-ipv6/main/ip_pool.csv": CSV_SAMPLE,
  });
  const r = await R.fetchQualitySource("yilovezy");
  const ips = r.entries.map((e) => e.ip);
  assert.ok(ips.includes("172.67.70.191"), "best_ips.txt 的 v4 要进来");
  assert.ok(ips.includes("2606:4700:10:ec6f:36c1:5388:43e2:1004"), "mobile_ips.txt 的 v6 要进来");
  assert.ok(ips.includes("2606:4700:a8:b2d8:7e2f:ff3e:b478:7315"), "cernet_ips.txt 的 v6 要进来");
  assert.ok(ips.includes("172.64.95.159"), "ip_pool.csv 的 v4 要进来");
  assert.ok(!ips.includes("IP"), "CSV 表头不能进池");
  assert.equal(r.invalid, 0);
});

test("1.3.11 fetchQualitySource(yilovezy)：单文件 404 只记日志，其余照常返回", async () => {
  R.fetch = mockFetch({
    "yilovezy/cf-best-ipv6/main/best_ips.txt": Y6_BEST_SAMPLE,
    "yilovezy/cf-best-ipv6/main/mobile_ips.txt": null, /* 这个文件挂了 */
    "yilovezy/cf-best-ipv6/main/cernet_ips.txt": Y6_CERNET_SAMPLE,
    "yilovezy/cf-best-ipv6/main/ip_pool.csv": CSV_SAMPLE,
  });
  const before = R.logs.length;
  const r = await R.fetchQualitySource("yilovezy");
  assert.ok(r.entries.length >= 5, "其余三个文件的结果要留着");
  const added = R.logs.slice(before).map((l) => l.msg).join("\n");
  assert.ok(added.includes("mobile_ips.txt 拉取失败"), added);
});

test("1.3.11 fetchQualitySource(yilovezy)：四个文件全失败才抛错", async () => {
  R.fetch = mockFetch({
    "yilovezy/cf-best-ipv6/main/best_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/mobile_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/cernet_ips.txt": null,
    "yilovezy/cf-best-ipv6/main/ip_pool.csv": null,
  });
  await assert.rejects(() => R.fetchQualitySource("yilovezy"), /四个文件全部拉取失败/);
});

test("1.3.11 未知源仍报错（不静默返回空）", async () => {
  await assert.rejects(() => R.fetchQualitySource("countrymerge"), /未知的优质源/);
});

/* ================= ④ isTrueCfIp 的 IPv6 分支 ================= */

test("1.3.11 isTrueCfIp：官方 ips-v6 段内的 v6 判真 CF，非 CF 段判假", () => {
  assert.equal(R.isTrueCfIp("2606:4700::1"), true);
  assert.equal(R.isTrueCfIp("2606:4700:a8::c6:7c88:9c3a"), true);
  assert.equal(R.isTrueCfIp("2400:cb00:1::1"), true);
  assert.equal(R.isTrueCfIp("2a06:98c0:1::1"), true);
  assert.equal(R.isTrueCfIp("2001:4860:4860::8888"), false); /* Google DNS，不是 CF */
  assert.equal(R.isTrueCfIp("2400:cb01::1"), false); /* 2400:cb00/32 之外 */
});

test("1.3.11 ipv6InCidr：/29 前缀按位比较（不是按 /32 截断）", () => {
  assert.equal(R.ipv6InCidr("2a06:98c0::1", "2a06:98c0::/29"), true);
  assert.equal(R.ipv6InCidr("2a06:98c7:ffff::1", "2a06:98c0::/29"), true);
  assert.equal(R.ipv6InCidr("2a06:98c8::1", "2a06:98c0::/29"), false);
  /* /29 下界外侧（2a06:98bf::/32 一整段都在 2a06:98c0::/29 之外）也必须判假 */
  assert.equal(R.ipv6InCidr("2a06:98bf::1", "2a06:98c0::/29"), false);
  assert.equal(R.ipv6InCidr("not-an-ip", "2a06:98c0::/29"), false);
});

/* ================= ⑤ 接线 ================= */

test("1.3.11 优质源列表：15 个源的底座（1.3.11 的 7 个在前，1.3.13 新增 12 个追加在后）", () => {
  const keys = Array.from(R.QUALITY_SOURCES).map((s) => s.key);
  /* 1.3.13 起是 19 个源：这里只断言 1.3.11 的 7 个仍在其位（新增源的清单由 v1313 测试锁定） */
  assert.deepEqual(keys.slice(0, 7), ["dustinwin", "wetest", "cfyes", "vps789", "cf090227", "liaowan", "yilovezy"]);
  const labels = Array.from(R.QUALITY_SOURCES).map((s) => s.label);
  assert.ok(labels.includes("三网优选 (liaowan001)"));
  assert.ok(labels.includes("CF 优选 v6 (yilovezy)"));
});

test("1.3.11 源地址常量指向两个仓库的真地址（含中文文件名的 URL 编码）", () => {
  assert.equal(R.LIAOWAN_URL,
    "https://raw.githubusercontent.com/liaowan001/cf-best-ip/main/%E4%B8%89%E7%BD%91%E4%BC%98%E9%80%89.txt");
  assert.equal(R.Y6_BEST_URL, "https://raw.githubusercontent.com/yilovezy/cf-best-ipv6/main/best_ips.txt");
  assert.equal(R.Y6_MOBILE_URL, "https://raw.githubusercontent.com/yilovezy/cf-best-ipv6/main/mobile_ips.txt");
  assert.equal(R.Y6_CERNET_URL, "https://raw.githubusercontent.com/yilovezy/cf-best-ipv6/main/cernet_ips.txt");
  assert.equal(R.Y6_POOL_URL, "https://raw.githubusercontent.com/yilovezy/cf-best-ipv6/main/ip_pool.csv");
});

test("1.3.11 卡面文案：实时源 5 个 → 7 个，并说明 v6 依赖本机有 v6", () => {
  assert.ok(rendererHtml.includes("另有 18 个实时源"));
  assert.ok(rendererHtml.includes("三网优选 liaowan001"));
  assert.ok(rendererHtml.includes("CF 优选 v6 yilovezy"));
  assert.ok(rendererHtml.includes("1.3.11 起支持 IPv6 候选"));
  assert.ok(!rendererHtml.includes("暂不支持 IPv6 解析"));
});

test("1.3.11 拼 URL 的地方 IPv6 带方括号：浏览器探测与 vless/trojan 节点链接", () => {
  const probe = extractFunction(rendererScript, "probeOnce");
  assert.ok(probe.includes('"https://"+urlHostOf(ip)'), "probeOnce 必须用 urlHostOf 包方括号");
  const links = extractFunction(rendererScript, "buildNodeLinks");
  assert.ok(links.includes("urlHostOf(r.ip)"), "vless/trojan 链接里的地址段要包方括号");
  /* urlHostOf 本身就在解析块里，沙箱里可直接调 */
  assert.equal(R.urlHostOf("2606:4700::1"), "[2606:4700::1]");
  assert.equal(R.urlHostOf("104.18.39.241"), "104.18.39.241");
});

test("1.3.11 结果读回 / 资产 / 边缘池接受 IPv6（不再按 isIPv4 一刀切）", () => {
  assert.ok(rendererScript.includes('typeof a.ip==="string" && normalizeIpAny(a.ip)'), "资产读回要认 v6");
  assert.ok(rendererScript.includes('typeof e.ip==="string" && normalizeIpAny(e.ip)'), "边缘池读回要认 v6");
  assert.ok(rendererScript.includes('if(!normalizeIpAny(ip)){ err.textContent="IP 写法不对'), "手填资产要认 v6");
});

/* ================= ⑥ 版本与发版纪律 ================= */

test("1.3.11 版本号：package / lock / 两份 index.html 徽标 / README / SYNC-RULES", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  assert.ok(fs.readFileSync(HTML_PATH, "utf8").includes(VH.badge));
  assert.ok(fs.readFileSync(ROOT_HTML_PATH, "utf8").includes(VH.badge));
  assert.ok(fs.readFileSync(README_PATH, "utf8").includes("v1.3.11"));
  assert.ok(fs.readFileSync(SYNC_PATH, "utf8").includes("桌面版 1.3.11"));
});

/* 与 v138/v139 同款不变量断言（不锁死具体版本）：清单版本不得超前于桌面版 package.json，
   否则就是提前写了未发版的版本；发版后 release job 回写清单时本用例保持绿，不用再改测试。
   1.3.9 评审曾修过同款写死 "1.3.8" 的断言（D1，b9055766）；本文件初版又写死了 "1.3.9"，
   推 v1.3.11 标签、清单回写后会在 main 上变红，评审直接改成不变量。 */
test("1.3.11 发版纪律：updates.json 的 windows 版本不超前于桌面版（只断言不变量，不锁死版本）", () => {
  const up = JSON.parse(fs.readFileSync(UPDATES_PATH, "utf8"));
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  const v = up.windows.version;
  assert.match(v, /^\d+\.\d+\.\d+$/, "清单版本应为合法 semver");
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number);
    const pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  assert.ok(cmp(v, pkg.version) <= 0, "清单版本不能超前于桌面版 package.json，否则就是提前写了未发版的版本");
  assert.ok(up.windows.downloadUrl.endsWith("youxuan-desktop-" + v + "-portable.exe"), "下载地址必须与清单版本一致");
  assert.match(up.windows.sha256, /^[0-9a-f]{64}$/);
  /* 1.3.14：android 清单版本同样只断言不变量（已发版的 1.3.1 之后，写死 1.2.0 会变红）：
     合法 semver、与下载地址一致、不超前于 android-app/package.json */
  const av = up.android.version;
  assert.match(av, /^\d+\.\d+\.\d+$/, "android 清单版本应为合法 semver");
  assert.ok(up.android.downloadUrl.match(new RegExp("youxuan-android-" + av.replace(/\./g,"\\.") + "-(?:release|debug)\\.apk$")), "android 下载地址必须与清单版本一致");
  const apkg = JSON.parse(fs.readFileSync(path.join(ROOT, "android-app", "package.json"), "utf8")).version;
  assert.ok(cmp(av, apkg) <= 0, "android 清单版本不能超前于 android-app/package.json");
});

test("1.3.11 两份 index.html 逐字节一致（SYNC-RULES 的副本要求）", () => {
  const a = fs.readFileSync(HTML_PATH, "utf8");
  const b = fs.readFileSync(ROOT_HTML_PATH, "utf8");
  assert.equal(a, b);
});
