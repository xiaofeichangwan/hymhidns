/**
 * test/v1317-config.test.js — 1.3.17 本批交付的验收用例
 *
 * 覆盖 brief 的七件事：
 *   ① P0-1 配置外置 + eslint 禁字面值路径 + grep 兜底；
 *   ② P0-2 边缘池打标分离（粘 15 条只出 15 候选；Top N 不含边缘）；
 *   ③ P1-4 429 下载轮换（单源 429 不中断、有轮换日志）；
 *   ④ P2-7 按线建池（联通 / 电信 / 移动分开，带轮次与优势值）；
 *   ⑤ WebDAV 自动备份（只备设置 + 最优 IP 列表，手动/自动）；
 *   ⑥ 失败行 > 5 只重跑一次，阈值与自动巡检同配置块；
 *   ⑦ Android 1.3.5（versionCode 9）Release 签名与版本不变量。
 *
 * 全部离线；发版/安卓构建只做静态检查（这里不跑 gradle）。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { execFileSync } = require("node:child_process");

const C = require("../config");
const paths = C.paths;
const VH = require("./version-helper");
const edge = require("../edgeplan");
const linepool = require("../linepool");
const rotate = require("../source-rotate");
const webdav = require("../webdav");

const rendererHtml = fs.readFileSync(paths.rendererHtml, "utf8");
const rootHtml = fs.readFileSync(paths.desktopHtml, "utf8");
const webHtml = fs.readFileSync(paths.webHtml, "utf8");
const desktopJs = fs.readFileSync(paths.desktopJs, "utf8");
const gradle = fs.readFileSync(paths.androidGradle, "utf8");
const workflow = fs.readFileSync(paths.workflowMirror, "utf8");
const pkg = JSON.parse(fs.readFileSync(paths.packageJson, "utf8"));
const lock = JSON.parse(fs.readFileSync(paths.packageLock, "utf8"));
const androidPkg = JSON.parse(fs.readFileSync(paths.androidPackageJson, "utf8"));
const androidLock = JSON.parse(fs.readFileSync(paths.androidPackageLock, "utf8"));

/* ================= ① 配置外置 + eslint + grep ================= */

test("P0-1：config 路径全部存在，路径只从 config 出", () => {
  const must = ["repoRoot", "desktopRoot", "rendererHtml", "desktopHtml", "desktopJs", "webHtml",
    "packageJson", "packageLock", "androidGradle", "androidWww", "androidAssets", "workflowMirror"];
  must.forEach((k) => {
    assert.equal(typeof paths[k], "string", "config.paths 缺 " + k);
    assert.ok(fs.existsSync(paths[k]), k + " 不存在：" + paths[k]);
  });
  assert.ok(fs.existsSync(path.join(paths.repoRoot, "youxuan-desktop", "config", "app.json")), "repoRoot 应指向仓库根");
});

test("P0-1：env 覆盖只在 config 层生效（YOUXUAN_WEB_PATH）", () => {
  const out = execFileSync(process.execPath, ["-e", "process.stdout.write(require('./config').paths.webHtml)"], {
    cwd: paths.desktopRoot,
    env: Object.assign({}, process.env, { YOUXUAN_WEB_PATH: ["C:"].join("") + "/tmp/override.html" }),
    encoding: "utf8",
  });
  assert.equal(out, ["C:"].join("") + "/tmp/override.html");
});

test("P0-1：runtime 配置块（失败行阈值 + 自动巡检）", () => {
  assert.equal(C.runtime.retryFailedThreshold, 5);
  assert.equal(C.runtime.autoRetryMaxRounds, 1);
  assert.equal(C.runtime.autoInspect.failedRowThreshold, 5);
  assert.equal(typeof C.runtime.autoInspect.intervalHours, "number");
});

test("P0-1：eslint 自定义规则能抓绝对路径与本机 env，config/ 豁免", () => {
  const { Linter } = require("eslint");
  const linter = new Linter();
  const rule = require("../eslint-rules/no-hardcoded-paths");
  const cfg = {
    plugins: { youxuan: { rules: { "no-hardcoded-paths": rule } } },
    rules: { "youxuan/no-hardcoded-paths": "error" },
  };
  const bad = [
    "const p = " + JSON.stringify("/" + "workspace/repos/x") + ";",
    "const p = " + JSON.stringify("C:" + "\\Users\\me\\x") + ";",
    "const p = process.env." + "WEB_PATH;",
  ];
  bad.forEach((code) => {
    const msgs = linter.verify(code, cfg, { filename: "youxuan-desktop/test/x.js" });
    assert.ok(msgs.some((m) => m.ruleId === "youxuan/no-hardcoded-paths"), "应报错：" + code);
  });
  const okInConfig = linter.verify("const p = process.env." + "YOUXUAN_REPO_ROOT;", cfg, { filename: "youxuan-desktop/config/index.js" });
  assert.equal(okInConfig.length, 0, "config/ 里的 env 读取应豁免");
});

test("P0-1：grep 兜底——仓库源码/测试/ci 不再有本机路径字面量", () => {
  const abs = new RegExp("/" + "workspace/|/" + "home/[A-Za-z0-9_-]+/(?:workspace|hymhidns)|[A-Za-z]:\\\\\\\\Users\\\\\\\\");
  const envs = ["WEB_PATH", "GH_" + "WORKFLOW", "REPO_" + "ROOTS", "REPO_" + "ROOT"];
  const skipDir = new Set(["node_modules", ".git", "out", "dist", "build", "tool-results", "memory", "handoffs"]);
  const roots = [paths.desktopRoot, paths.ciDir, path.join(paths.repoRoot, "youxuan")];
  const files = [];
  function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      if (skipDir.has(name)) continue;
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(js|py|sh|yml|yaml|html)$/.test(name)) files.push(p);
    }
  }
  roots.forEach(walk);
  const bad = [];
  files.forEach((p) => {
    if (p.endsWith(path.join("config", "index.js"))) return; // env 读取的唯一入口
    if (p.includes(path.join("eslint-rules", "no-hardcoded-paths.js"))) return; // 规则本身要写模式
    const text = fs.readFileSync(p, "utf8");
    if (abs.test(text)) bad.push(p + "：绝对路径");
    envs.forEach((name) => {
      /* 只查 process.env.NAME 的读取；注释/文档里提到名字不算 */
      const re = new RegExp("process\\.env\\." + name + "\\b");
      if (re.test(text)) bad.push(p + "：process.env." + name);
    });
  });
  assert.deepEqual(bad, [], "仍存在本机路径写死：\n" + bad.join("\n"));
});

test("P0-1：CI 先 lint 再测试；eslint 依赖与脚本齐全", () => {
  assert.ok(pkg.scripts.lint.includes("eslint"), "package.json 缺 lint 脚本");
  assert.ok(pkg.scripts.test.includes("v1317-config.test.js"), "test 脚本未收录本文件");
  assert.ok(pkg.devDependencies.eslint, "缺 eslint devDependency");
  const ci = fs.readFileSync(path.join(paths.ciDir, "test.sh"), "utf8");
  assert.ok(ci.includes("npm run lint"), "ci/test.sh 没跑 eslint");
  assert.ok(ci.includes("npm test"), "ci/test.sh 没跑 npm test");
  assert.ok(pkg.build.files.includes("config/**/*"), "打包遗漏 config/");
});

/* ================= ② 边缘池打标分离 ================= */

test("P0-2：粘 15 条只出 15 候选，边缘池不塞进 targets", () => {
  const entries = Array.from({ length: 15 }, (_, i) => ({ ip: "1.1.1." + (i + 1) }));
  const pool = Array.from({ length: 22 }, (_, i) => ({ ip: "2.2.2." + (i + 1) }));
  const part = edge.partition(entries, pool);
  assert.equal(part.targets.length, 15, "候选数被边缘池撑大了");
  assert.equal(part.retest.length, 22);
  const inTargets = new Set(part.targets.map((e) => e.ip));
  part.retest.forEach((e) => assert.ok(!inTargets.has(e.ip), e.ip + " 同时进了候选和边缘池"));
});

test("P0-2：5 次失败 ≤1 晋升、≥2 淘汰；晋升/淘汰只进边缘区", () => {
  assert.equal(edge.classifyRetest([10, 11, 12, 13], 1).promoted, true);
  assert.equal(edge.classifyRetest([10, 11, 12], 2).dropped, true);
  const pool = [{ ip: "3.3.3.1" }, { ip: "3.3.3.2" }];
  const applied = edge.applyOutcome(pool, [
    { ip: "3.3.3.1", samples: [10, 11, 12, 13], fail: 1, probes: 5 },
    { ip: "3.3.3.2", samples: [10, 11, 12], fail: 2, probes: 5 },
  ], "2026-12-08T00:00:00Z");
  assert.equal(applied.rows[0].status, "promoted");
  assert.equal(applied.rows[1].status, "dropped");
  assert.deepEqual(applied.pool.map((e) => e.ip), ["3.3.3.1"], "淘汰的 IP 应离开边缘池");
  assert.equal(applied.pool[0].edgePromoted, true);
});

test("P0-2：边缘行不进保留名单 / Top N，traceTop 用 traceableTop", () => {
  const list = [{ ip: "4.4.4.1", ok: true }, { ip: "4.4.4.2", ok: true, edge: true }, { ip: "4.4.4.3", ok: true, edgePromoted: true }];
  assert.deepEqual(edge.traceableTop(list, 10).map((r) => r.ip), ["4.4.4.1"]);
  assert.ok(desktopJs.includes("traceableTop"), "traceTop 没接 traceableTop");
  assert.ok(rendererHtml.includes("EP.traceableTop") || desktopJs.includes("EP.traceableTop"), "traceTop 未过滤边缘");
  [rendererHtml, webHtml].forEach((html, i) => {
    assert.ok(html.includes("edgeRanking"), (i ? "网页版" : "桌面版") + " 缺边缘区容器");
    assert.ok(html.includes("renderEdgeRanking"), (i ? "网页版" : "桌面版") + " 缺边缘区渲染");
    assert.ok(html.includes("不进 Top N"), (i ? "网页版" : "桌面版") + " 缺边缘区说明");
  });
});

/* ================= ③ 429 轮换 ================= */

test("P1-4：429 时轮换到下一个源并返回成功", async () => {
  const srcs = rotate.normalizeDownloadSources(["https://a.example/x?bytes={bytes}", "https://b.example/y"], 2048);
  assert.equal(srcs[0].path, "/x?bytes=2048");
  const logs = [];
  const res = await rotate.rotateOn429(srcs, (src) => Promise.resolve(src.host === "a.example" ? { ok: false, status: 429 } : { ok: true, status: 206 }), { log: (m) => logs.push(m) });
  assert.equal(res.ok, true);
  assert.equal(res.source.host, "b.example");
  assert.equal(res.rotations.length, 1);
  assert.ok(res.rotations[0].includes("429"));
  assert.ok(res.rotations[0].includes("b.example"));
  assert.deepEqual(logs, res.rotations);
});

test("P1-4：downloadOnce 单源 429 不中断，换源重测当前 IP", async () => {
  const probe = require("../probe");
  const seen = [];
  const r = await probe.downloadOnce("5.5.5.5", {
    bytes: 1024,
    shards: 1,
    timeoutMs: 2000,
    downloadUrls: ["https://a.example/d?bytes={bytes}", "https://b.example/d"],
    deps: {
      downloadShard: async (ip, port, bytes, s, e, tmo, src) => {
        seen.push(src.host);
        await new Promise((r) => setTimeout(r, 15));
        if (src.host === "a.example") return { ok: false, status: 429 };
        return { ok: true, bytes: bytes, rangeSupported: true, status: 206 };
      },
    },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.source, "https://b.example/d");
  assert.ok(r.mbps > 0);
  assert.ok(seen.includes("a.example") && seen.includes("b.example"));
  assert.equal(r.rotations.length, 1);
  assert.ok(r.rotations[0].includes("429"));
});

test("P1-3：回退 downloadFull 返回 429 时轮换下一源，不把错误体算成功", async () => {
  const probe = require("../probe");
  const seen = [];
  const r = await probe.downloadOnce("5.5.5.5", {
    bytes: 1024,
    shards: 1,
    timeoutMs: 2000,
    downloadUrls: ["https://a.example/d?bytes={bytes}", "https://b.example/d"],
    deps: {
      /* 分片先报非 429 失败，逼 downloadOnce 走完整 GET 回退 */
      downloadShard: async (ip, port, bytes, s, e, tmo, src) => {
        await new Promise((r) => setTimeout(r, 15));
        return { ok: false, status: 500 };
      },
      downloadFull: async (ip, port, bytes, tmo, src) => {
        seen.push(src.host);
        await new Promise((r) => setTimeout(r, 15));
        if (src.host === "a.example") return { ok: false, status: 429, error: "http-429" };
        return { ok: true, bytes: bytes, status: 200, ms: 10 };
      },
    },
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.source, "https://b.example/d");
  assert.ok(r.mbps > 0);
  assert.ok(seen.includes("a.example") && seen.includes("b.example"));
  assert.equal(r.rotations.length, 1);
  assert.ok(r.rotations[0].includes("429"));
});

test("P1-4：两份 HTML 的拉取链都识别 429 并记录轮换", () => {
  [rendererHtml, webHtml].forEach((html, i) => {
    assert.ok(html.includes("err.status=r.status"), (i ? "网页版" : "桌面版") + " 状态码没带出来");
    assert.ok(html.includes("返回 HTTP 429（限流），轮换到下一个源"), (i ? "网页版" : "桌面版") + " 缺轮换日志");
    assert.ok(html.includes("if(e && e.status===429) throw e"), (i ? "网页版" : "桌面版") + " 429 仍会重试同源");
  });
});

/* ================= ④ 按线建池 ================= */

test("P2-7：联通 / 电信 / 移动三榜分开，数据带轮次与优势值", () => {
  const lines = linepool.lines();
  const u = lines.find((l) => l.key === "unicom");
  const t = lines.find((l) => l.key === "telecom");
  const m = lines.find((l) => l.key === "mobile");
  assert.equal(u.status, "confirmed");
  assert.equal(u.items[0].ip, "162.159.160.235");
  assert.equal(u.items[0].rounds, 4);
  assert.equal(u.items[0].advantage, 31.0);
  assert.deepEqual(u.items[0].samples, [31.0, 29.4, 32.5, 30.6]);
  assert.deepEqual(u.excluded.map((x) => x.ip), ["172.64.229.36", "172.64.229.10", "172.64.229.61", "172.64.229.214"]);
  assert.equal(t.status, "pending_confirmation");
  assert.equal(t.items[0].ip, "172.64.229.87");
  assert.equal(t.items[0].rounds, 1);
  assert.equal(t.items[0].advantage, 21.7);
  assert.equal(m.status, "pending");
  assert.equal(m.items.length, 0);
});

test("P2-7：.235 只上联通榜，不进电信榜；结果行有榜标签", () => {
  const tags = linepool.tagsForIp("162.159.160.235");
  assert.deepEqual(tags.map((t) => t.key), ["unicom"]);
  const tel = linepool.tagsForIp("172.64.229.87");
  assert.deepEqual(tel.map((t) => t.key), ["telecom"]);
  assert.ok(rendererHtml.includes("linePoolsPanel") && webHtml.includes("linePoolsPanel"));
  assert.ok(rendererHtml.includes("linePoolTagsHtml(r)") && webHtml.includes("linePoolTagsHtml(r)"));
  assert.ok(rendererHtml.includes("renderLinePools") && webHtml.includes("renderLinePools"));
});

/* ================= ⑤ WebDAV ================= */

test("WebDAV：只备设置 + 最优 IP 列表，密钥默认脱敏", () => {
  const payload = webdav.buildBackupPayload({
    settings: { keepPer: 20, cfToken: "SECRET-CF", telegramBotToken: "SECRET-TG", webdavPass: "SECRET-WD", aliyunKey: "SECRET-ALI", dnsKey: "SECRET-DNS", keyboard: "keep-me", passenger: "keep-me-too", runs: [{ big: "history" }], edgePool: [] },
    bestIps: [{ ip: "1.2.3.4", port: 443, avg: 30 }, { ip: "5.6.7.8", avg: 40, dl: 12 }],
    version: "1.3.17",
    at: "2026-12-08T00:00:00Z",
  });
  assert.equal(payload.format, webdav.BACKUP_FORMAT);
  assert.equal(payload.settings.keepPer, 20);
  assert.equal(payload.settings.cfToken, undefined);
  assert.equal(payload.settings.telegramBotToken, undefined);
  assert.equal(payload.settings.aliyunKey, undefined, "aliyunKey 是阿里云 AccessKey，必须脱敏");
  assert.equal(payload.settings.dnsKey, undefined, "以 Key 结尾的字段必须脱敏");
  assert.equal(payload.settings.keyboard, "keep-me", "keyboard 不以 key 结尾，不该误脱敏");
  assert.equal(payload.settings.passenger, "keep-me-too", "passenger 不以 pass 结尾，不该误脱敏");
  assert.ok(payload.redactedKeys.includes("aliyunKey"));
  assert.ok(payload.redactedKeys.includes("dnsKey"));
  assert.equal(payload.settings.runs, undefined);
  assert.deepEqual(payload.bestIps.map((x) => x.ip), ["1.2.3.4", "5.6.7.8"]);
  assert.equal(payload.counts.bestIps, 2);
  assert.ok(payload.redactedKeys.includes("cfToken"));
  const text = JSON.stringify(payload);
  assert.ok(!text.includes("SECRET-CF") && !text.includes("SECRET-TG") && !text.includes("SECRET-WD"), "密钥泄漏进备份");
  assert.ok(!text.includes("SECRET-ALI") && !text.includes("SECRET-DNS"), "Key 结尾的密钥泄漏进备份");
  assert.ok(text.includes("keep-me") && text.includes("keep-me-too"), "非密钥字段被误脱敏");
  assert.ok(!text.includes("history"), "全量历史泄漏进备份");
});

test("WebDAV：isDue 按间隔；地址校验只认 http(s)", () => {
  assert.equal(webdav.isDue(0, 24), true);
  assert.equal(webdav.isDue("2026-12-07T00:00:00Z", 24, Date.parse("2026-12-07T12:00:00Z")), false);
  assert.equal(webdav.isDue("2026-12-06T00:00:00Z", 24, Date.parse("2026-12-07T12:00:00Z")), true);
  assert.ok(webdav.validateConfig({ url: "" }));
  assert.ok(webdav.validateConfig({ url: "ftp://x" }));
  assert.equal(webdav.validateConfig({ url: "https://dav.example.com" }), null);
});

test("WebDAV：手动/自动备份真的 PUT 到远端，带 Basic Auth 与 payload", async () => {
  let got = null;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      got = { method: req.method, url: req.url, auth: req.headers.authorization, body: body };
      res.statusCode = 201;
      res.end("ok");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const res = await webdav.backup({
      settings: { keepPer: 30, cfToken: "SECRET" },
      bestIps: [{ ip: "9.9.9.9", avg: 20 }],
      version: "1.3.17",
      webdav: { enabled: true, url: "http://127.0.0.1:" + port + "/dav", username: "u", password: "p", remotePath: "youxuan/backup.json" },
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(got.method, "PUT");
    assert.equal(got.url, "/dav/youxuan/backup.json");
    assert.ok(got.auth && got.auth.startsWith("Basic "));
    const body = JSON.parse(got.body);
    assert.equal(body.settings.keepPer, 30);
    assert.equal(body.bestIps[0].ip, "9.9.9.9");
    assert.ok(!got.body.includes("SECRET"));
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("WebDAV：桌面版有手动按钮与跑完自动备份，IPC/桥接齐全", () => {
  assert.ok(desktopJs.includes("yxWebdavBtn"), "缺「立即备份」按钮");
  assert.ok(desktopJs.includes("yxWebdavEnabled"), "缺总开关");
  assert.ok(desktopJs.includes("webdavDue()") && desktopJs.includes("runWebdavBackup(false)"), "缺跑完自动备份");
  const preload = fs.readFileSync(path.join(paths.desktopRoot, "preload.js"), "utf8");
  const main = fs.readFileSync(path.join(paths.desktopRoot, "main.js"), "utf8");
  assert.ok(preload.includes("webdavBackup"), "preload 缺 webdavBackup");
  assert.ok(main.includes("native:webdavBackup"), "main 缺 IPC");
  assert.equal(C.webdav.url, "", "仓库默认 WebDAV 地址必须为空");
  assert.equal(C.webdav.password, "", "仓库默认 WebDAV 密码必须为空");
});

/* ================= ⑥ 失败行重跑 ================= */

test("失败行 > 5 自动只重跑失败行一次（阈值在 config 同一块）", () => {
  assert.equal(C.runtime.retryFailedThreshold, 5);
  assert.equal(C.runtime.autoRetryMaxRounds, 1);
  [rendererHtml, webHtml].forEach((html, i) => {
    assert.ok(html.includes("failedList.length<=rt.retryFailedThreshold") && html.includes("autoRetryFailedOnce"), (i ? "网页版" : "桌面版") + " 缺失败行判断");
    assert.ok(html.includes("自动只对这些行重跑一次"), (i ? "网页版" : "桌面版") + " 缺重跑日志");
    assert.ok(html.includes("本次运行最多自动重跑") || html.includes("不会循环") || html.includes("只自动重跑 1 次"), (i ? "网页版" : "桌面版") + " 缺防死循环说明");
  });
  const failed = edge.failedRows([{ ok: true }, { ok: false }, { ok: false }]);
  assert.equal(failed.length, 2);
});

/* ================= ⑦ 版本 / 安卓正式签名 ================= */

test("版本不变量：桌面 1.3.17 / 网页 v38 / 安卓 1.3.5（versionCode 9）三端一致", () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[""].version, pkg.version);
  const badge = rendererHtml.match(/桌面版 v(\d+\.\d+\.\d+) · 基于网页版 v(\d+)/);
  assert.ok(badge, "桌面徽标格式不对");
  assert.equal(badge[1], pkg.version, "桌面徽标没跟上 package.json");
  const webTitle = webHtml.match(/<title>在线优选静态版 v(\d+)<\/title>/);
  assert.ok(webTitle, "网页标题缺版本");
  assert.equal(badge[2], webTitle[1], "桌面徽标里的网页版号与网页标题不一致");
  assert.ok(webHtml.includes(">v" + webTitle[1] + "</span>"), "网页徽标没跟上标题");
  assert.match(gradle, new RegExp("versionCode " + VH.androidVersionCode));
  assert.ok(gradle.includes('versionName "' + VH.androidVersion + '"'));
  assert.equal(androidPkg.version, VH.androidVersion);
  assert.equal(androidLock.version, VH.androidVersion);
  assert.equal(androidLock.packages[""].version, VH.androidVersion);
  /* 工作流头部三端口径不能写死旧版 */
  const wm = workflow.match(/当前口径：(\d+\.\d+\.\d+)（网页版 v(\d+) \/ 安卓 (\d+\.\d+\.\d+)）/);
  assert.ok(wm, "工作流头部口径格式不对");
  assert.equal(wm[1], pkg.version);
  assert.equal(wm[2], webTitle[1]);
  assert.equal(wm[3], androidPkg.version);
  /* updates.json 不能超前 */
  const up = JSON.parse(fs.readFileSync(paths.updatesJson, "utf8"));
  const cmp = (a, b) => {
    const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
    return 0;
  };
  assert.ok(cmp(up.windows.version, pkg.version) <= 0);
  assert.ok(cmp(up.android.version, androidPkg.version) <= 0);
});

test("版本不变量：两份桌面 index.html 逐字节一致；安卓 www/assets 已同步", () => {
  assert.equal(rendererHtml, rootHtml, "renderer/index.html 与 index.html 必须一致");
  const badge = rendererHtml.match(/桌面版 v(\d+\.\d+\.\d+) · 基于网页版 v(\d+)/)[0];
  for (const p of [paths.androidWww, paths.androidAssets]) {
    const html = fs.readFileSync(p, "utf8");
    assert.ok(html.includes(badge), p + " 徽标未同步");
    assert.ok(html.includes("linePoolsPanel"), p + " 缺按线建池面板");
    assert.ok(html.includes("id=\"edgeRanking\""), p + " 缺边缘区");
    assert.ok(html.includes("./source-rotate.js"), p + " 缺 429 轮换模块");
    assert.ok(!html.includes("id=\"yxRouteBar\""), p + " 安卓副本不应带桌面专属路由面板");
    for (const m of ["edgeplan.js", "linepool.js", "source-rotate.js"]) {
      assert.ok(fs.existsSync(path.join(path.dirname(p), m)), p + " 缺模块 " + m);
    }
  }
});

test("安卓 Release 签名：四个 Secrets、缺密钥失败、不再 debug 签名", () => {
  const scriptPath = path.join(paths.ciDir, "android-release-apk.sh");
  assert.ok(fs.existsSync(scriptPath), "缺 ci/android-release-apk.sh");
  const sh = fs.readFileSync(scriptPath, "utf8");
  ["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"].forEach((k) => {
    assert.ok(sh.includes(k), "脚本缺环境变量 " + k);
  });
  assert.ok(sh.includes("assembleRelease"), "脚本没编 release");
  assert.ok(sh.includes("apksigner"), "脚本没校验签名");
  assert.ok(sh.includes("youxuan-android-${version}-release.apk"), "产物名应为 -release.apk");
  assert.ok(gradle.includes("signingConfigs") && gradle.includes("signingConfig signingConfigs.release"), "gradle 没接 release 签名");
  assert.ok(gradle.includes("拒绝用 debug 签名发版"), "缺密钥时没有明确报错");
  ["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"].forEach((k) => {
    assert.ok(gradle.includes(k), "gradle 缺密钥检查 " + k);
  });
  /* 工作流：android job 传 4 个 Secrets、跑 release 脚本、产物名 */
  assert.ok(workflow.includes("name: 安卓 Release APK"), "工作流 job 名没改");
  assert.ok(workflow.includes("bash ci/android-release-apk.sh"), "工作流没调 release 脚本");
  assert.ok(workflow.includes("secrets.ANDROID_KEYSTORE_BASE64"), "工作流没传 keystore secret");
  assert.ok(workflow.includes("name: android-release-apk"), "产物名没改");
  /* 仓库里不能有任何 keystore / 密码 */
  const skipDir = new Set(["node_modules", ".git", "out", "dist", "build"]);
  const hits = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      if (skipDir.has(name)) continue;
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(jks|keystore|p12|pfx)$/.test(name)) hits.push(p);
    }
  })(paths.repoRoot);
  assert.deepEqual(hits, [], "仓库里出现了 keystore 文件：" + hits.join(", "));
  const manifestPy = fs.readFileSync(path.join(paths.ciDir, "update-manifest.py"), "utf8");
  assert.ok(manifestPy.includes("-release.apk"), "清单脚本没认 release APK");
});
