/**
 * test/v1318-review.test.js — 1.3.18 本批交付的验收用例（第二批：呈现层 / 接线 / 版本 / 网页与安卓同步）
 *
 * 覆盖：
 *   ① 竞品五件套在共享渲染层的实现（双数并列、注册地vs出口、方差、失败清单、来源溯源）；
 *   ② 证据分级（入口 / 路径 / 起源 / 标签分开）与「起源 ASN ≠ 路径 ASN」文案；
 *   ③ 复测失败项入口（临时范围 + 绕过历史跳过 + 不改候选池）；
 *   ④ CFST-GUI HTML 源提取 + URL 去重；
 *   ⑤ 桌面专属接线（SNI / 离线归属 IPC、打包清单、init 调用）与安卓不得带桌面专属块；
 *   ⑥ 版本不变量（桌面 1.3.18 / 网页 v39 / 安卓 1.3.6 code 10）与发版纪律；
 *   ⑦ Q3.1：下载源三处硬编码一致性；Q3.1 之外还锁 config 的 attrib / nodeIntervalMs。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const VH = require("./version-helper");
const C = require("../config");
const rotate = require("../source-rotate");

const ROOT = path.join(__dirname, "..");
const rendererHtml = fs.readFileSync(path.join(ROOT, "renderer", "index.html"), "utf8");
const rootHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const rendererScript = rendererHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const webHtml = fs.readFileSync(C.paths.webHtml, "utf8");
const webScript = webHtml.match(/<script>([\s\S]*?)<\/script>/)[1];
const desktopJs = fs.readFileSync(path.join(ROOT, "desktop.js"), "utf8");
const rendererJs = fs.readFileSync(path.join(ROOT, "renderer", "desktop.js"), "utf8");
const mainJs = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
const preloadJs = fs.readFileSync(path.join(ROOT, "preload.js"), "utf8");
const androidWww = fs.readFileSync(C.paths.androidWww, "utf8");
const androidAssets = fs.readFileSync(C.paths.androidAssets, "utf8");
const androidJs = fs.readFileSync(path.join(ROOT, "android-app", "www", "desktop.js"), "utf8");
const pkg = JSON.parse(fs.readFileSync(C.paths.packageJson, "utf8"));
const updates = JSON.parse(fs.readFileSync(C.paths.updatesJson, "utf8"));
const registryJson = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "source-registry.json"), "utf8"));

/* ---------------- 抽取工具（与既有用例同一套路） ---------------- */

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
  throw new Error("unclosed " + name);
}
function extractVar(src, name) {
  const m = new RegExp("var " + name + "\\s*=").exec(src);
  assert.ok(m, "var " + name + " not found");
  const end = src.indexOf(";\n", m.index);
  return src.slice(m.index, end + 1);
}

function sandboxOf(src, names, extra) {
  const sandbox = Object.assign({
    console,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    Date,
    isFinite,
    URL,
    esc: (s) => String(s == null ? "" : s),
    window: {},
  }, extra || {});
  vm.createContext(sandbox);
  vm.runInContext(
    [
      extractVar(src, "__yxRegistrySummary"),
      extractFunction(src, "varianceOf"),
      extractFunction(src, "varTagHtml"),
      extractFunction(src, "initialLatencyOf"),
      extractFunction(src, "preciseSpeedOf"),
      extractFunction(src, "dualMetricsHtml"),
      extractFunction(src, "egressColoOf"),
      extractFunction(src, "registryPlaceOf"),
      extractFunction(src, "registrationVsEgressHtml"),
      extractFunction(src, "currentRunAtText"),
      extractFunction(src, "sourceProvenanceHtml"),
      extractFunction(src, "evidenceOf"),
      extractFunction(src, "routeAsnText"),
      extractFunction(src, "evidenceHtml"),
      extractFunction(src, "failRowsOf"),
      extractFunction(src, "registryTableOf"),
      extractFunction(src, "looksLikeHtml"),
      extractFunction(src, "stripHtmlToText"),
      extractFunction(src, "parseHtmlIpList"),
      extractFunction(src, "normalizeUrlKey"),
    ].join("\n"),
    sandbox
  );
  return sandbox;
}

/* ---------------- ① 竞品五件套 ---------------- */

test("varianceOf：样本标准差（分母 n−1），< 2 个样本返回 null", () => {
  const sb = sandboxOf(rendererScript, []);
  assert.equal(sb.varianceOf({ samples: [24] }), null);
  assert.equal(sb.varianceOf({ samples: [24, 26] }), 1.4);
  assert.equal(sb.varianceOf({ samples: [10, 10, 10] }), 0);
  assert.equal(sb.varianceOf({ samples: [24, 26, "x"] }), 1.4);
});

test("dualMetricsHtml：初测（共享带宽）与精测（独占带宽）并列且带口径标注", () => {
  const sb = sandboxOf(rendererScript, []);
  const html = sb.dualMetricsHtml({ ip: "1.2.3.4", tcp: 12, samples: [30, 31], dl: 88.5 });
  assert.ok(html.includes("初测 12 ms · 共享带宽"));
  assert.ok(html.includes("精测 88.5 Mbps · 独占带宽"));
  assert.ok(html.includes("共享带宽初测"), "必须标明初测口径");
  assert.ok(html.includes("独占带宽精测") || html.includes("独占带宽"));
  const onlyInit = sb.dualMetricsHtml({ ip: "1.2.3.4", samples: [30] });
  assert.ok(onlyInit.includes("初测 30 ms"));
  assert.ok(!onlyInit.includes("精测"));
  assert.equal(sb.dualMetricsHtml({}), "");
});

test("registrationVsEgressHtml：注册地与实际出口并列（Anycast 说明）", () => {
  const sb = sandboxOf(rendererScript, [], {
    regionName: (cc) => ({ CN: "中国", JP: "日本" }[cc] || cc),
    pxColoOf: (ip) => (ip === "1.2.3.4" ? "NRT" : null),
  });
  const html = sb.registrationVsEgressHtml({ ip: "1.2.3.4", region: "CN", geo: { cc: "CN", city: "上海", colo: null } });
  assert.ok(html.includes("注册地 中国 · 上海"));
  assert.ok(html.includes("实际出口 NRT"));
  assert.ok(html.includes("任播"), "必须写清任播下注册地 ≠ 落地");
  assert.equal(sb.registrationVsEgressHtml({ ip: "9.9.9.9" }), "");
});

test("sourceProvenanceHtml：来源 + 本轮时间；来源未知写候选池", () => {
  const sb = sandboxOf(rendererScript, [], {
    sourceLabelOf: (ip) => (ip === "1.2.3.4" ? "LancelotRar top400" : "候选池"),
    runs: [{ at: new Date("2026-12-13T10:00:00+08:00") }],
  });
  const html = sb.sourceProvenanceHtml({ ip: "1.2.3.4" });
  assert.ok(html.includes("来源 LancelotRar top400"));
  assert.ok(/2026/.test(html));
  assert.ok(sb.sourceProvenanceHtml({ ip: "9.9.9.9" }).includes("来源 候选池"));
});

test("failRowsOf：连接失败与有丢包都算失败项；正常行不算", () => {
  const sb = sandboxOf(rendererScript, []);
  const rows = sb.failRowsOf([
    { ip: "1.1.1.1", ok: true, fail: 0 },
    { ip: "2.2.2.2", ok: false },
    { ip: "3.3.3.3", ok: true, fail: 2, att: 5 },
    { ip: "", ok: false },
  ]);
  assert.deepEqual(rows.map((r) => r.ip), ["2.2.2.2", "3.3.3.3"]);
});

/* ---------------- ② 证据分级 ---------------- */

test("evidenceOf / evidenceHtml：入口 / 路径 / 起源 / 标签分开，写明起源 ASN ≠ 路径 ASN", () => {
  const sb = sandboxOf(rendererScript, [], {
    resultAsn: () => "AS13335",
    premiumInfoOf: () => null,
    carrierTagKey: () => "CTCC",
    sourceLabelOf: () => "LancelotRar top400",
    runs: [{ at: new Date("2026-12-13T10:00:00+08:00") }],
    window: {
      __yxRouteResults: {
        "1.2.3.4": {
          ok: true,
          targetHit: true,
          entryAsn: { idx: 2, ip: "202.97.1.1", asn: 4134, label: "163" },
          pathAsns: [{ idx: 2, ip: "202.97.1.1", asn: 4134, label: "163" }, { idx: 3, ip: "59.43.18.1", asn: 4809, label: "CN2" }],
        },
      },
      __yxOriginAsn: { "1.2.3.4": { asn: 13335, label: "Cloudflare", prefix: "162.158.0.0/15", stale: false } },
    },
  });
  const e = sb.evidenceOf({ ip: "1.2.3.4" });
  assert.equal(e.entry.asn, 4134);
  assert.equal(e.path.length, 2);
  assert.equal(e.origin.asn, 13335);
  assert.equal(e.targetHit, true);
  const html = sb.evidenceHtml({ ip: "1.2.3.4" });
  ["① 入口 ASN", "② 路径 ASN", "③ 起源 ASN", "④ 标签 / 溯源", "入口 ASN ≠ 路径 ASN ≠ 起源 ASN", "AS209242"].forEach((k) => {
    assert.ok(html.includes(k), "证据分级缺 " + k);
  });
  const empty = sb.evidenceHtml({ ip: "5.5.5.5" });
  assert.ok(empty.includes("未验路由"));
});

/* ---------------- ③ 复测失败项入口 ---------------- */

test("复测失败项：临时范围、绕过历史跳过、用完即清、不改候选池", () => {
  [rendererScript, webScript].forEach((src) => {
    assert.ok(src.includes("var retestScopeIps=null"), "缺临时范围");
    assert.ok(src.includes("var retestBypassHistory=false"), "缺历史跳过开关");
    assert.ok(src.includes("window.__yxRetestFailed = retestFailedRows"), "缺一键入口");
    assert.ok(src.includes("retestScopeIps = rows.map(function(r){ return r.ip; });"));
    assert.ok(src.includes("var retestScope = retestScopeIps;\n  retestScopeIps = null;"));
    assert.ok(src.includes("retestBypassHistory= true") || src.includes("retestBypassHistory = true"));
  });
  assert.ok(rendererHtml.includes('id="failPanel"'));
  assert.ok(rendererHtml.includes('id="evidencePanel"'));
  assert.ok(rendererScript.includes("renderFailPanel();"));
  assert.ok(rendererScript.includes("data-evidence="));
});

/* ---------------- ④ HTML 源提取 + URL 去重 ---------------- */

test("HTML 源提取：剥脚本/样式/标签后只留 IP 与地区标注", () => {
  const sb = sandboxOf(rendererScript, [], {
    parsePoolText: (text) => {
      const entries = [];
      for (const line of String(text).split(/\r?\n/)) {
        const m = /^\s*(\d{1,3}(?:\.\d{1,3}){3})(?::(\d+))?\s*#?\s*([A-Z]{2})?/.exec(line);
        if (m) entries.push({ ip: m[1], port: m[2] ? Number(m[2]) : null, region: m[3] || null });
      }
      return { entries, invalid: 0, cidrs: [] };
    },
  });
  const html = `<html><head><style>.x{color:red}</style></head><body>
  <script>var fake="9.9.9.9";</script>
  <table><tr><td>104.16.1.1:443</td><td>#JP</td></tr>
  <tr><td>172.64.1.2:2053</td><td>#HK</td></tr></table>
  <p>更新时间 2026-12-13 10:00</p></body></html>`;
  assert.equal(sb.looksLikeHtml(html), true);
  assert.equal(sb.looksLikeHtml("104.16.1.1#JP\n"), false);
  const p = sb.parseHtmlIpList(html);
  assert.equal(p.html, true);
  assert.deepEqual(p.entries.map((e) => e.ip), ["104.16.1.1", "172.64.1.2"]);
  assert.equal(p.entries[0].region, "JP");
  assert.ok(!sb.stripHtmlToText(html).includes("9.9.9.9"), "脚本里的假 IP 不应留下");
});

test("URL 去重：忽略协议/大小写/尾斜杠；同链接只导一次", () => {
  const sb = sandboxOf(rendererScript, []);
  assert.equal(sb.normalizeUrlKey("https://Example.com/a/"), sb.normalizeUrlKey("http://example.com/a"));
  assert.equal(sb.normalizeUrlKey("https://example.com/a?x=1"), "example.com/a?x=1");
  assert.notEqual(sb.normalizeUrlKey("https://example.com/a"), sb.normalizeUrlKey("https://example.com/b"));
  [rendererScript, webScript].forEach((src) => {
    assert.ok(src.includes("importedUrlKeys[ukey]"), "缺同链接跳过");
    assert.ok(src.includes("looksLikeHtml(text)? parseHtmlIpList(text) : parsePoolText(text)"));
  });
});

/* ---------------- ⑤ 桌面专属接线 + 安卓剥离 ---------------- */

test("桌面专属：SNI 与离线归属的 IPC / 桥接 / 面板 / init 都在，安卓副本不带", () => {
  assert.ok(mainJs.includes('ipcMain.handle("native:sniProbe"'));
  ["attribStatus", "attribRefresh", "attribOf", "attribPrescreen", "attribSelfCheck"].forEach((m) => {
    assert.ok(mainJs.includes('ipcMain.handle("native:' + m + '"'), "main 缺 " + m);
    assert.ok(preloadJs.includes(m + ":"), "preload 缺 " + m);
  });
  assert.ok(preloadJs.includes("sourceRegistry: readSourceRegistry()"));
  assert.ok(desktopJs.includes("NATIVE.sniProbe(ip"));
  assert.ok(desktopJs.includes("NATIVE.attribPrescreen(ips)"));
  assert.ok(desktopJs.includes("initSniSection();"));
  assert.ok(desktopJs.includes("initAttribSection();"));
  assert.ok(rendererHtml.includes('id="yxSniPanel"'));
  assert.ok(rendererHtml.includes('id="yxAttribPanel"'));
  ["yxRouteBar", "yxSniPanel", "yxAttribPanel", "data-route", "attribStatus", "sniProbe"].forEach((k) => {
    assert.ok(!androidWww.includes(k), "安卓 www 不应带桌面专属块：" + k);
    assert.ok(!androidJs.includes(k), "安卓 desktop.js 不应带桌面专属块：" + k);
  });
  assert.equal(androidWww, androidAssets, "安卓 www 与 assets 必须逐字节一致");
  assert.ok(androidWww.includes('id="failPanel"'));
  assert.ok(androidWww.includes("__yxRegistrySummary"));
});

test("证据分级在网页/安卓都只收适用子集（不引用原生桥接）", () => {
  assert.ok(webHtml.includes("evidenceHtml") || webScript.includes("function evidenceHtml"));
  assert.ok(!webHtml.includes("youxuanNative"));
  assert.ok(!webHtml.includes("__yxTraceRoute"));
  assert.ok(webScript.includes('typeof __yxRegistrySummary!=="undefined"'));
});

/* ---------------- ⑥ 版本与发版纪律 ---------------- */

test("版本：桌面 1.3.18 / 网页 v39 / 安卓 1.3.6（versionCode 10）", () => {
  assert.equal(pkg.version, "1.3.18");
  assert.equal(VH.lock.version, "1.3.18");
  assert.equal(VH.lock.packages[""].version, "1.3.18");
  assert.equal(VH.badgeDesktop, "1.3.18");
  assert.equal(VH.webVersion, "39");
  assert.equal(VH.androidVersion, "1.3.6");
  assert.equal(VH.androidVersionCode, "10");
  assert.equal(VH.androidPkg.version, "1.3.6");
  assert.equal(rootHtml, rendererHtml, "两份桌面 HTML 必须逐字节一致");
  assert.equal(desktopJs, rendererJs, "两份 desktop.js 必须逐字节一致");
});

test("发版纪律：updates.json 不超前、没打 v1.3.18 标签的痕迹", () => {
  /* 1.3.18 正式发版前这里写死 windows 1.3.17 / android 1.3.5（「清单不许超前」）；
     v1.3.18 推标签后 release job 把清单回写为 1.3.18 / 1.3.6（dd5a3d4），写死值必红。
     改成同 v138 / 1.3.11 / 1.3.16 的不变量口径：清单版本不超前于三端开发版本、
     下载地址与版本自洽、sha256 合法——发版回写后本用例保持绿，不用每轮再改。 */
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  const wv = updates.windows.version;
  assert.match(wv, /^\d+\.\d+\.\d+$/, "清单 windows 版本应为合法 semver");
  assert.ok(cmp(wv, pkg.version) <= 0, "清单 windows 版本不能超前于 package.json，否则就是提前写了未发版的版本");
  assert.ok(updates.windows.downloadUrl.endsWith("youxuan-desktop-" + wv + "-portable.exe"), "windows 下载地址必须与清单版本一致");
  assert.match(updates.windows.sha256, /^[0-9a-f]{64}$/);
  const av = updates.android.version;
  assert.match(av, /^\d+\.\d+\.\d+$/, "清单 android 版本应为合法 semver");
  assert.ok(cmp(av, VH.androidPkg.version) <= 0, "清单 android 版本不能超前于 android-app/package.json");
  assert.ok(updates.android.downloadUrl.match(new RegExp("youxuan-android-" + av.replace(/\./g, "\\.") + "-(?:release|debug)\\.apk$")), "android 下载地址必须与清单版本一致");
  assert.ok(!rendererHtml.includes("v1.3.18 标签已打"));
  const workflow = fs.readFileSync(C.paths.workflowMirror, "utf8");
  assert.ok(workflow.includes("当前口径：1.3.18"));
});

/* ---------------- ⑦ 配置一致性与打包清单 ---------------- */

test("Q3.1：下载源三处硬编码一致（config / app.json / source-rotate）", () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "app.json"), "utf8"));
  assert.deepEqual(C.download.urls, app.download.urls);
  assert.deepEqual(C.download.urls, rotate.DEFAULT_DOWNLOAD_URLS);
});

test("config：attrib 块与 nodeIntervalMs（cfnb 部分同步）都在，死配置 paths 已删", () => {
  const app = JSON.parse(fs.readFileSync(path.join(ROOT, "config", "app.json"), "utf8"));
  assert.ok(app.attrib && Array.isArray(app.attrib.ispipFiles) && app.attrib.ispipFiles.length >= 3);
  assert.ok(Array.isArray(app.attrib.bgpAsns) && app.attrib.bgpAsns.some((x) => x.asn === 4809));
  assert.equal(app.download.nodeIntervalMs, 0);
  assert.equal(C.download.nodeIntervalMs, 0);
  assert.equal(app.paths, undefined, "app.json 的 paths 是死配置，应已删除");
  assert.ok(C.attrib.cacheDir);
  assert.equal(C.attrib.ttlHours, 24);
  assert.equal(C.attrib.fallbackDays, 7);
});

test("打包清单与 preload：新模块会被打进安装包，来源注册表随 config 走", () => {
  ["attrib.js", "registry.js"].forEach((f) => assert.ok(pkg.build.files.includes(f), "build.files 缺 " + f));
  assert.ok(pkg.build.files.includes("config/**/*"));
  assert.ok(registryJson.isolated.length >= 3);
});
