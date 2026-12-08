/**
 * test/v136-upgrade.test.js — 桌面版 1.3.6：逐端口探测 / 阶段漏斗 / 出站端点校验 /
 * 更新下载进度 / 金丝雀巡检 / 工作流 P0-2 / 版本号（node:test）
 *
 * 纯函数从 renderer/index.html 原样抽出（与 v25/v131 同款抽取法）；接线部分
 * 读交付文件做静态断言——这些是“有没有接上”的问题，跑真 IPC 属于 Electron
 * smoke 的活，这里不做。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const http = require("node:http");
const crypto = require("node:crypto");
const os = require("node:os");

const ROOT = path.join(__dirname, "..");
const RENDERER = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML = path.join(ROOT, "index.html");
const DESKTOP_JS = path.join(ROOT, "desktop.js");
const RENDERER_JS = path.join(ROOT, "renderer", "desktop.js");
const WEB_HTML = path.join(ROOT, "..", "youxuan", "index.html");
const ANDROID_HTML = path.join(ROOT, "android-app", "www", "index.html");
const ANDROID_JS = path.join(ROOT, "android-app", "www", "desktop.js");
const ANDROID_JAVA = path.join(ROOT, "android-app", "android", "app", "src", "main", "java", "com", "youxuan", "optimizer", "YouxuanProbe.java");
const PRELOAD = path.join(ROOT, "preload.js");
const MAIN = path.join(ROOT, "main.js");
const PKG = path.join(ROOT, "package.json");
const LOCK = path.join(ROOT, "package-lock.json");
const UPDATES = path.join(ROOT, "updates.json");
const WORKFLOW = path.join(ROOT, "..", "ci", "workflow-ci-and-build.yml");

const html = fs.readFileSync(RENDERER, "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function extractFunction(src, name) {
  const re = new RegExp("function " + name + "\\s*\\(");
  const m = re.exec(src);
  assert.ok(m, "function " + name + " not found in renderer");
  let i = src.indexOf("{", m.index);
  assert.ok(i >= 0, "no body for " + name);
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

/* ================= 1. 端口三分支 ================= */

function loadPortFns() {
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(script, "normalizePort"), sandbox);
  vm.runInContext(extractFunction(script, "resolveProbePort"), sandbox);
  return sandbox;
}

test("端口三分支：候选自带端口优先 > 用户指定端口 > 443", () => {
  const R = loadPortFns();
  assert.equal(R.resolveProbePort({ ip: "1.2.3.4", port: 2053 }, 443), 2053, "自带端口应优先");
  assert.equal(R.resolveProbePort({ ip: "1.2.3.4", port: "8443" }, 8080), 8443, "字符串端口也要认");
  assert.equal(R.resolveProbePort({ ip: "1.2.3.4" }, 2083), 2083, "没自带端口 → 用户指定端口");
  assert.equal(R.resolveProbePort({ ip: "1.2.3.4" }, 0), 443, "portFilter=0（不限）→ 443");
  assert.equal(R.resolveProbePort({ ip: "1.2.3.4" }, null), 443, "两者都没有 → 443");
  assert.equal(R.resolveProbePort(null, 2053), 2053, "entry 为空也不抛错");
});

test("端口合法性：只认 1–65535 的整数，非法值退回下一分支", () => {
  const R = loadPortFns();
  assert.equal(R.normalizePort("2053"), 2053);
  assert.equal(R.normalizePort(0), null);
  assert.equal(R.normalizePort(65536), null);
  assert.equal(R.normalizePort("abc"), null);
  assert.equal(R.normalizePort(null), null);
  assert.equal(R.resolveProbePort({ ip: "1.1.1.1", port: 99999 }, 443), 443);
});

/* ================= 2. probeOnce 的端口透传 ================= */

function loadProbeOnce(extra) {
  const calls = { urls: [], native: [] };
  const sandbox = Object.assign({
    window: {
      youxuanNative: {},
      __yxNativeProbeOnce: function (ip, timeoutMs, signal, port) {
        calls.native.push({ ip, port });
        return Promise.resolve(12);
      },
    },
    performance: { now: (() => { let t = 1000; return () => (t += 5); })() },
    fetch: function (url) { calls.urls.push(url); return Promise.reject(new Error("x")); },
    AbortController,
    setTimeout, clearTimeout,
    console,
  }, extra || {});
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(script, "normalizePort"), sandbox);
  vm.runInContext(extractFunction(script, "resolveProbePort"), sandbox);
  /* 1.3.11：浏览器分支用 urlHostOf 给 IPv6 地址包方括号（v4 原样返回） */
  sandbox.urlHostOf = (ip) => (String(ip).indexOf(":") >= 0 ? "[" + String(ip).replace(/^\[|\]$/g, "") + "]" : String(ip));
  vm.runInContext(extractFunction(script, "probeOnce"), sandbox);
  return { probeOnce: sandbox.probeOnce, calls };
}

test("probeOnce：原生命中按解析出的端口调用 __yxNativeProbeOnce", async () => {
  const { probeOnce, calls } = loadProbeOnce();
  await probeOnce("1.2.3.4", 3000, undefined, 2053);
  assert.deepEqual(calls.native, [{ ip: "1.2.3.4", port: 2053 }]);
});

test("probeOnce：浏览器分支把非 443 端口写进 URL；443 不写", async () => {
  const { probeOnce, calls } = loadProbeOnce({ window: {} });
  await probeOnce("1.2.3.4", 500, undefined, 2053);
  await probeOnce("1.2.3.5", 500, undefined, 443);
  assert.equal(calls.urls[0], "https://1.2.3.4:2053/cdn-cgi/trace");
  assert.equal(calls.urls[1], "https://1.2.3.5/cdn-cgi/trace");
});

/* ================= 3. 接线：preload / main / desktop.js / 安卓 ================= */

test("接线：preload 透传 opts、主进程把 opts.port 交给 probe.probeOnce", () => {
  const preload = fs.readFileSync(PRELOAD, "utf8");
  const main = fs.readFileSync(MAIN, "utf8");
  assert.match(preload, /probe:\s*\(ip, timeoutMs, opts\)\s*=>\s*ipcRenderer\.invoke\("native:probe", ip, timeoutMs, opts \|\| \{\}\)/);
  assert.match(main, /ipcMain\.handle\("native:probe", async \(_e, ip, timeoutMs, opts\)/);
  assert.match(main, /probe\.probeOnce\(ip, \{ timeoutMs: timeoutMs \|\| 3000, port: o\.port \}\)/);
  const probe = fs.readFileSync(path.join(ROOT, "probe.js"), "utf8");
  assert.match(probe, /const port = clampInt\(o\.port, 443, 1, 65535\)/);
});

test("接线：desktop.js 的 __yxNativeProbeOnce 收第 4 个参数并放进 opts.port；下载段也带端口", () => {
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.match(d, /window\.__yxNativeProbeOnce = function \(ip, timeoutMs, signal, port\)/);
  assert.match(d, /NATIVE\.probe\(ip, timeoutMs, opts\)/);
  assert.match(d, /port: \(typeof r\.port === "number" && r\.port > 0\) \? r\.port : undefined/);
});

test("安卓桥接与原生插件都接了 port（不传按 443）", () => {
  const bridge = fs.readFileSync(path.join(ROOT, "renderer", "youxuan-native-android.js"), "utf8");
  const java = fs.readFileSync(ANDROID_JAVA, "utf8");
  assert.match(bridge, /probe: function \(ip, timeoutMs, opts\)/);
  assert.match(bridge, /call\.port = p/);
  assert.match(bridge, /download: function \(ip, opts\)[\s\S]*call\.port = p/);
  assert.match(java, /private static int clampPort\(int p\)/);
  assert.match(java, /int port = clampPort\(call\.getInt\("port", 443\)\);/);
  assert.ok(java.includes("openTlsSocket(String ip, int port, int timeoutMs)"));
  assert.ok(java.includes("plain.connect(new InetSocketAddress(ip, port), timeoutMs)"));
});

test("非 443 失败只标「该端口直连失败」，不否决 443", () => {
  assert.ok(html.includes("function portTagHtml(r)"));
  assert.ok(html.includes("端口 '+p+' 直连失败"));
  assert.ok(html.includes("不代表该 IP 的 443 不可用"));
  /* 443 的条目不加标签 */
  assert.ok(html.includes("if(p===443) return \"\";"));
});

/* ================= 4. 出站端点安全校验 ================= */

function loadOutbound() {
  const sandbox = { URL, console };
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(script, "outboundUrlError"), sandbox);
  return sandbox.outboundUrlError;
}

test("出站端点校验：公网 http/https 放行", () => {
  const f = loadOutbound();
  for (const u of [
    "https://raw.githubusercontent.com/a/b/main/x.txt",
    "https://cdn.jsdelivr.net/gh/a/b@main/x.txt",
    "http://example.com/list.txt",
    "https://1.1.1.1/list.txt",
    "https://8.8.8.8:8443/list.txt",
  ]) assert.equal(f(u), "", u + " 应放行");
});

test("出站端点校验：回环 / 内网 / 链路本地 / 元数据 / 非 http 全部拦下", () => {
  const f = loadOutbound();
  const bad = [
    "http://localhost/x",
    "https://foo.localhost/x",
    "http://127.0.0.1/x",
    "http://127.1.2.3/x",
    "http://0.0.0.0/x",
    "http://10.0.0.1/x",
    "http://172.16.5.5/x",
    "http://172.31.255.1/x",
    "http://192.168.1.1/x",
    "http://169.254.169.254/latest/meta-data/",
    "http://100.64.0.1/x",
    "http://224.0.0.1/x",
    "http://[::1]/x",
    "http://[fe80::1]/x",
    "http://[fd00::1]/x",
    "http://metadata.google.internal/x",
    "http://instance-data/x",
    "ftp://example.com/x",
    "file:///etc/passwd",
    "",
  ];
  for (const u of bad) assert.notEqual(f(u), "", u + " 应被拦下");
  /* 172.32 不在 172.16/12 内，不该误杀 */
  assert.equal(f("http://172.32.0.1/x"), "");
});

test("出站端点校验接在 fetchWithTimeout 上（所有远端来源拉取都过这一道）", () => {
  assert.match(script, /function fetchWithTimeout\(url, ms\)\{\n  var guard = outboundUrlError\(url\);\n  if\(guard\) return Promise\.reject\(new Error\(guard\)\);/);
  /* 手填链接的入口也提前给提示，不等到 fetch 才报 */
  assert.ok(html.includes('var badUrl=outboundUrlError(url);'));
  assert.ok(html.includes('srcNotice="这个链接不能拉："+badUrl'));
});

/* ================= 5. 阶段漏斗与总耗时 ================= */

test("阶段漏斗：面板与「扫描 → 候选 → 通过 → 达标」四段都在，总耗时按秒/分显示", () => {
  assert.ok(html.includes('id="yxFunnel"'));
  assert.ok(html.includes('chip("扫描"') && html.includes('chip("候选"') && html.includes('chip("通过"') && html.includes('chip("达标"'));
  assert.ok(html.includes("本轮总耗时"));
  assert.ok(html.includes("funnelStart(scannedAll, targets.length)"));
  assert.ok(html.includes("funnelEnd();"));
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(script, "fmtElapsed"), sandbox);
  assert.equal(sandbox.fmtElapsed(900), "1 秒");
  assert.equal(sandbox.fmtElapsed(65000), "1 分 5 秒");
  assert.equal(sandbox.fmtElapsed(120000), "2 分");
});

test("阶段漏斗：渲染器、网页版、安卓副本都有（不是只做了桌面）", () => {
  for (const [label, p] of [["desktop", ROOT_HTML], ["web", WEB_HTML], ["android", ANDROID_HTML]]) {
    const s = fs.readFileSync(p, "utf8");
    assert.ok(s.includes('id="yxFunnel"'), label + " 缺漏斗面板");
    assert.ok(s.includes("function renderFunnel()"), label + " 缺 renderFunnel");
  }
});

/* ================= 6. 更新下载进度 ================= */

test("更新下载进度：preload 订阅 / main 发事件 / desktop.js 有进度条，三处接上", () => {
  const preload = fs.readFileSync(PRELOAD, "utf8");
  const main = fs.readFileSync(MAIN, "utf8");
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(preload.includes("onUpdateProgress"));
  assert.ok(preload.includes('ipcRenderer.on("native:updateProgress"'));
  assert.ok(main.includes('mainWindow.webContents.send("native:updateProgress"'));
  assert.ok(main.includes("onProgress: (received, total)"));
  assert.ok(d.includes('id="yxUpdateProgFill"'));
  assert.ok(d.includes('id="yxUpdateProgText"'));
  assert.ok(d.includes("NATIVE.onUpdateProgress(function (p)"));
  assert.ok(d.includes("stopUpdateProgress();"));
});

test("updater.downloadAndVerify 真的逐块回调进度（回环 HTTP 服务器）", async () => {
  const updater = require("../updater");
  const payload = Buffer.alloc(300 * 1024, 7);
  const hash = crypto.createHash("sha256").update(payload).digest("hex");
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(payload.length) });
    /* 分两块发，确保 onProgress 至少被叫两次 */
    res.write(payload.subarray(0, 150 * 1024));
    setTimeout(() => res.end(payload.subarray(150 * 1024)), 10);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const dest = path.join(os.tmpdir(), "youxuan-v136-progress-" + Date.now() + ".bin");
  const events = [];
  try {
    const r = await updater.downloadAndVerify("http://127.0.0.1:" + port + "/f.bin", hash, dest, {
      onProgress: (received, total) => events.push({ received, total }),
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(events.length >= 2, "onProgress 至少两次");
    assert.equal(events[events.length - 1].received, payload.length);
    assert.equal(events[events.length - 1].total, payload.length);
  } finally {
    try { fs.unlinkSync(dest); } catch (e) { /* ignore */ }
    await new Promise((r) => server.close(r));
  }
});

/* ================= 7. 轻量金丝雀巡检 ================= */

test("金丝雀巡检：开关/数量进 DS，定时器到点只复测边缘池，池空才跑全量", () => {
  const d = fs.readFileSync(DESKTOP_JS, "utf8");
  assert.ok(d.includes("canaryEnabled: false"));
  assert.ok(d.includes("canaryTopN: 30"));
  assert.ok(d.includes('id="yxCanaryEnabled"'));
  assert.ok(d.includes('id="yxCanaryTopN"'));
  assert.ok(d.includes("window.__yxCanaryRun = function ()"));
  assert.ok(d.includes("3 次失败淘汰") || d.includes('" 次失败淘汰'));
  assert.match(d, /DS\.canaryEnabled && \(window\.edgePool \|\| \[\]\)\.length > 0/);
  assert.ok(d.includes("边缘池为空，先跑一次全量补池"));
  /* 复用现有边缘池与精选源，不新建后端 */
  assert.ok(d.includes("window.edgePool"));
  assert.ok(d.includes("window.autoLoadDefaultSources"));
});

/* ================= 8. 工作流 P0-2 ================= */

test("工作流正本：release 需要 test，且 v* 标签时正本不一致直接失败", () => {
  const y = fs.readFileSync(WORKFLOW, "utf8");
  assert.match(y, /needs: \[test, android, windows\]/);
  assert.ok(y.includes("工作流正本一致性（v* 标签强制）"));
  assert.ok(y.includes('if [[ "$GITHUB_REF" == refs/tags/v* ]]; then'));
  assert.ok(y.includes("exit 1"));
  assert.ok(y.includes("::warning title=工作流正本未同步"));
});

/* ================= 9. 版本号与清单 ================= */

test("桌面版版本号跟随 package.json（当前 1.3.9）：package-lock 顶层与徽标一致", () => {
  const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
  assert.equal(pkg.version, VH.pkgVersion);
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  for (const p of [RENDERER, ROOT_HTML, ANDROID_HTML]) {
    assert.ok(fs.readFileSync(p, "utf8").includes(VH.badge), p + " 徽标未升 1.3.9");
  }
  assert.ok(pkg.scripts.test.includes("test/v136-upgrade.test.js"), "test 脚本未补 v136");
});

test("updates.json：1.3.6 未发版前不写假的 1.3.6 条目（避免线上 1.3.5 用户被提示下 404）", () => {
  const m = JSON.parse(fs.readFileSync(UPDATES, "utf8"));
  assert.match(m._note, /1\.3\.6/);
  /* windows 条目的版本与下载地址必须自洽：1.3.5 指向 1.3.5 的资产 */
  assert.equal(m.windows.downloadUrl.includes("youxuan-desktop-" + m.windows.version + "-portable.exe"), true);
  assert.match(m.windows.sha256, /^[0-9a-f]{64}$/);
});

/* ================= 10. netroute 评审三处硬伤 ================= */

test("netroute：AS9808 标 CMNET、不再有明文 HTTP 备援、59.43 不再硬拆 GIA", () => {
  const src = fs.readFileSync(path.join(ROOT, "netroute.js"), "utf8");
  assert.ok(src.includes('9808: { carrier: "cm", tier: "backbone", label: "CMNET" }'));
  assert.ok(src.includes('58453: { carrier: "cm", tier: "backbone", label: "CMI" }'));
  assert.ok(src.includes('58807: { carrier: "cm", tier: "premium", label: "CMIN2" }'));
  assert.ok(!/require\("http"\)/.test(src), "不应再 require http");
  assert.ok(!src.includes("http://ip-api.com"), "不应再有明文 ip-api 备援");
  assert.ok(!src.includes("CN2 GIA"), "不应再有 CN2 GIA 硬标签");
  assert.ok(src.includes('https://ipapi.co/'));
});

/* ================= 11. 安卓副本不含桌面专属入口 ================= */

test("安卓 www：没有去程路由面板/按钮/桥接调用，但有 1.3.6 的新功能", () => {
  const a = fs.readFileSync(ANDROID_HTML, "utf8");
  const aj = fs.readFileSync(ANDROID_JS, "utf8");
  assert.ok(!a.includes("yxRouteBar"), "安卓不应有去程路由面板");
  assert.ok(!a.includes("data-route"), "安卓不应渲染验路由按钮");
  assert.ok(!aj.includes("NATIVE.routeTrace"), "安卓 desktop.js 不应调用 routeTrace");
  assert.ok(a.includes("function outboundUrlError"), "安卓缺出站校验");
  assert.ok(a.includes("function resolveProbePort"), "安卓缺逐端口解析");
  assert.ok(a.includes('id="yxFunnel"'), "安卓缺阶段漏斗");
});
