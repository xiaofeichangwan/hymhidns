/**
 * test/updater.test.js — 检查更新模块的测试（node:test）
 *
 * 纯函数直接测；联网部分用本机回环 HTTP 服务器测（127.0.0.1 不走沙箱出口
 * 代理，结果真实可信）；涉及公网的数字一律不在这里断言。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const updater = require("../updater");

/* ---------- 版本比较 ---------- */

test("compareVersions: 基本大小", () => {
  assert.equal(updater.compareVersions("1.0.0", "1.0.0"), 0);
  assert.equal(updater.compareVersions("1.0.1", "1.0.0"), 1);
  assert.equal(updater.compareVersions("1.0.0", "1.0.1"), -1);
  assert.equal(updater.compareVersions("1.10.0", "1.9.0"), 1); // 不能按字典比
  assert.equal(updater.compareVersions("2.0", "1.9.9"), 1);
  assert.equal(updater.compareVersions("1.0", "1.0.0"), 0); // 缺段按 0 补
  assert.equal(updater.compareVersions("v1.2.3", "1.2.3"), 0); // 前导 v 容忍
  assert.equal(updater.compareVersions(" 1.1.0 ", "1.1.0"), 0);
});

test("compareVersions: 预发布", () => {
  assert.equal(updater.compareVersions("1.0.0-alpha", "1.0.0"), -1);
  assert.equal(updater.compareVersions("1.0.0", "1.0.0-alpha"), 1);
  assert.equal(updater.compareVersions("1.0.0-alpha", "1.0.0-beta"), -1);
  assert.equal(updater.compareVersions("1.0.0-beta", "1.0.0-rc.1"), -1);
  assert.equal(updater.compareVersions("1.0.0-alpha.1", "1.0.0-alpha.2"), -1);
  assert.equal(updater.compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10"), -1);
  assert.equal(updater.compareVersions("1.0.0-alpha", "1.0.0-alpha.1"), -1);
  assert.equal(updater.compareVersions("1.0.0-rc.1", "1.0.0"), -1);
  assert.equal(updater.compareVersions("1.0.0+build.5", "1.0.0"), 0); // 构建元数据忽略
});

test("compareVersions: 非法输入返回 null", () => {
  assert.equal(updater.compareVersions("", "1.0.0"), null);
  assert.equal(updater.compareVersions("abc", "1.0.0"), null);
  assert.equal(updater.compareVersions("1.x.0", "1.0.0"), null);
  assert.equal(updater.compareVersions(null, "1.0.0"), null);
  assert.equal(updater.compareVersions("1.0.0", undefined), null);
});

/* ---------- 清单校验 ---------- */

function goodManifest() {
  return {
    app: "youxuan-desktop",
    windows: {
      version: "1.1.0",
      downloadUrl: "https://hym.hidns.vip/youxuan-desktop/youxuan-desktop-1.1.0.exe",
      sha256: "a".repeat(64),
      releaseNotes: "新增检查更新",
      minVersion: "1.0.0",
    },
    android: {
      version: "1.1.0",
      downloadUrl: "https://hym.hidns.vip/youxuan-desktop/youxuan-optimizer-1.1.0.apk",
      sha256: "b".repeat(64),
    },
  };
}

test("parseManifestEntry: 正常清单", () => {
  const r = updater.parseManifestEntry(goodManifest(), "windows");
  assert.equal(r.ok, true);
  assert.equal(r.entry.version, "1.1.0");
  assert.equal(r.entry.sha256, "a".repeat(64));
  assert.equal(r.entry.releaseNotes, "新增检查更新");
  assert.equal(r.entry.minVersion, "1.0.0");
  const ra = updater.parseManifestEntry(goodManifest(), "android");
  assert.equal(ra.ok, true);
  assert.equal(ra.entry.minVersion, ""); // 没写就是空
});

test("parseManifestEntry: 坏清单逐项拒绝", () => {
  const m = goodManifest();
  assert.equal(updater.parseManifestEntry(null, "windows").ok, false);
  assert.equal(updater.parseManifestEntry({}, "windows").ok, false); // 缺平台
  const badVer = goodManifest(); badVer.windows.version = "x";
  assert.equal(updater.parseManifestEntry(badVer, "windows").ok, false);
  const badUrl = goodManifest(); badUrl.windows.downloadUrl = "ftp://example.com/x.exe";
  assert.equal(updater.parseManifestEntry(badUrl, "windows").ok, false);
  const badHash = goodManifest(); badHash.windows.sha256 = "zz".repeat(32);
  assert.equal(updater.parseManifestEntry(badHash, "windows").ok, false);
  const shortHash = goodManifest(); shortHash.windows.sha256 = "a".repeat(63);
  assert.equal(updater.parseManifestEntry(shortHash, "windows").ok, false);
  const badMin = goodManifest(); badMin.windows.minVersion = "nope";
  assert.equal(updater.parseManifestEntry(badMin, "windows").ok, false);
});

/* ---------- 回环服务器上的拉清单 / 查更新 / 下载校验 ---------- */

function serve(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, url: "http://127.0.0.1:" + server.address().port });
    });
  });
}

test("checkForUpdate: 有新版 / 已最新 / 更旧", async () => {
  const m = goodManifest();
  const { server, url } = await serve((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(m));
  });
  try {
    const newer = await updater.checkForUpdate(url + "/updates.json", "windows", "1.0.0");
    assert.equal(newer.ok, true);
    assert.equal(newer.updateAvailable, true);
    assert.equal(newer.latestVersion, "1.1.0");
    assert.equal(newer.sha256, "a".repeat(64));

    const same = await updater.checkForUpdate(url + "/updates.json", "windows", "1.1.0");
    assert.equal(same.ok, true);
    assert.equal(same.updateAvailable, false);

    const ahead = await updater.checkForUpdate(url + "/updates.json", "windows", "1.2.0");
    assert.equal(ahead.ok, true);
    assert.equal(ahead.updateAvailable, false);

    const android = await updater.checkForUpdate(url + "/updates.json", "android", "1.0.0");
    assert.equal(android.ok, true);
    assert.equal(android.updateAvailable, true);
    assert.equal(android.sha256, "b".repeat(64));
  } finally {
    server.close();
  }
});

test("checkForUpdate: 当前版本低于 minVersion 时拒绝", async () => {
  const m = goodManifest();
  const { server, url } = await serve((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(m));
  });
  try {
    const r = await updater.checkForUpdate(url + "/updates.json", "windows", "0.9.0");
    assert.equal(r.ok, false);
    assert.match(r.error, /update-requires-min-version:1\.0\.0/);
  } finally {
    server.close();
  }
});

test("checkForUpdate: 拉不到 / 坏 JSON / 404 都报 ok:false", async () => {
  const { server, url } = await serve((req, res) => {
    if (req.url === "/bad.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{not json");
    } else if (req.url === "/empty.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    } else {
      res.writeHead(404);
      res.end("nope");
    }
  });
  try {
    assert.equal((await updater.checkForUpdate(url + "/bad.json", "windows", "1.0.0")).ok, false);
    assert.equal((await updater.checkForUpdate(url + "/empty.json", "windows", "1.0.0")).ok, false);
    const nf = await updater.checkForUpdate(url + "/missing.json", "windows", "1.0.0");
    assert.equal(nf.ok, false);
    assert.match(nf.error, /http-404/);
    // 非 https 且非回环的清单地址直接拒绝
    const bad = await updater.checkForUpdate("http://example.com/updates.json", "windows", "1.0.0");
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "manifest-url-not-allowed");
  } finally {
    server.close();
  }
});

test("downloadAndVerify: 哈希对上写盘，哈希不对删文件、目标不留档", async () => {
  const payload = Buffer.from("fake-new-version-binary-content");
  const goodHash = crypto.createHash("sha256").update(payload).digest("hex");
  const { server, url } = await serve((req, res) => {
    if (req.url === "/nope.bin") {
      res.writeHead(404);
      res.end("nope");
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(payload.length),
    });
    res.end(payload);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-upd-"));
  try {
    const dest = path.join(dir, "new-version.bin");
    const ok = await updater.downloadAndVerify(url + "/f.bin", goodHash, dest);
    assert.equal(ok.ok, true);
    assert.equal(ok.path, dest);
    assert.equal(ok.bytes, payload.length);
    assert.equal(fs.readFileSync(dest).toString(), payload.toString());
    assert.equal(await updater.sha256File(dest), goodHash);

    // 哈希不对：返回失败，且目标路径和 .part 都不存在
    const dest2 = path.join(dir, "bad.bin");
    const bad = await updater.downloadAndVerify(url + "/f.bin", "0".repeat(64), dest2);
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "sha256-mismatch");
    assert.equal(fs.existsSync(dest2), false);
    assert.equal(fs.existsSync(dest2 + ".part"), false);

    // 404：同样不留文件
    const dest3 = path.join(dir, "nf.bin");
    const nf = await updater.downloadAndVerify(url + "/nope.bin", goodHash, dest3);
    assert.equal(nf.ok, false);
    assert.equal(fs.existsSync(dest3), false);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadAndVerify: 非 https 下载地址拒绝", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-upd-"));
  try {
    const r = await updater.downloadAndVerify(
      "http://example.com/x.exe", "a".repeat(64), path.join(dir, "x.bin"));
    assert.equal(r.ok, false);
    assert.equal(r.error, "download-url-not-allowed");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- 更新包保存目录（2026-12-04 修：portable 临时目录丢包 bug） ---------- */

/* 路径夹具用拼接构造，避免在源码里留下本机绝对路径字面量（1.3.17 eslint 规则） */
const W = (...parts) => parts.join("\\");
const U = (...parts) => "/" + parts.join("/");

test("resolveUpdateSaveDir: 打包形态优先用 PORTABLE_EXECUTABLE_DIR", () => {
  const portable = W("D:", "youxuan");
  const downloads = W("C:", "Users", "lei", "Downloads");
  const dev = W("C:", "Users", "lei", "AppData", "Roaming", "youxuan", "updates");
  const execDir = W("C:", "Users", "lei", "AppData", "Local", "Temp", "nsa1234.tmp"); // 假的临时解压目录
  const got = updater.resolveUpdateSaveDir(true, { PORTABLE_EXECUTABLE_DIR: portable }, downloads, dev);
  assert.equal(got, portable);
  assert.notEqual(got, execDir);
});

test("resolveUpdateSaveDir: 打包形态没有 PORTABLE_EXECUTABLE_DIR 时回退到下载目录", () => {
  const downloads = W("C:", "Users", "lei", "Downloads");
  const dev = W("C:", "Users", "lei", "AppData", "Roaming", "youxuan", "updates");
  const execDir = W("C:", "Users", "lei", "AppData", "Local", "Temp", "nsa1234.tmp");
  // 三种“没有”的形态：env 里没这个键、空串、env 本身是 null
  for (const env of [{}, { PORTABLE_EXECUTABLE_DIR: "" }, { PORTABLE_EXECUTABLE_DIR: "   " }, null, undefined]) {
    const got = updater.resolveUpdateSaveDir(true, env, downloads, dev);
    assert.equal(got, downloads, "env=" + JSON.stringify(env));
    assert.notEqual(got, execDir);
  }
});

test("resolveUpdateSaveDir: 开发形态直接用 devDir，不受环境变量影响", () => {
  const portable = W("D:", "youxuan");
  const downloads = W("C:", "Users", "lei", "Downloads");
  const dev = U("home", "lei", ".config", "youxuan", "updates");
  assert.equal(
    updater.resolveUpdateSaveDir(false, { PORTABLE_EXECUTABLE_DIR: portable }, downloads, dev),
    dev
  );
  assert.equal(updater.resolveUpdateSaveDir(false, {}, downloads, dev), dev);
});

/* ---------- 下载镜像 / 加速前缀（2026-12-05：换域名/套反代不用重新编包） ---------- */

test("applyMirrorPrefix: 空前缀原样、{url} 占位替换、否则前缀拼接，非 http(s) 前缀拒绝", () => {
  const u = "https://github.com/xiaofeichangwan/hymhidns/releases/latest/download/youxuan-desktop-1.3.5-portable.exe";
  assert.equal(updater.applyMirrorPrefix(u, ""), u);
  assert.equal(updater.applyMirrorPrefix(u, "   "), u);
  assert.equal(updater.applyMirrorPrefix(u, null), u);
  assert.equal(updater.applyMirrorPrefix(u, "https://ghproxy.example.com/"), "https://ghproxy.example.com/" + u);
  assert.equal(updater.applyMirrorPrefix(u, "https://ghproxy.example.com"), "https://ghproxy.example.com/" + u);
  assert.equal(updater.applyMirrorPrefix(u, "https://m.example.com/{url}"), "https://m.example.com/" + u);
  assert.equal(updater.applyMirrorPrefix(u, "ftp://mirror.example.com"), null); /* 填了镜像却静默走直连更糟，直接报错 */
});

test("downloadAndVerify: 带镜像前缀时请求镜像地址，SHA256 校验照旧（镜像给错文件照样丢弃）", async () => {
  const payload = Buffer.from("mirrored-binary-content");
  const goodHash = crypto.createHash("sha256").update(payload).digest("hex");
  const seen = [];
  const { server, url } = await serve((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(payload.length) });
    res.end(payload);
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-mirror-"));
  try {
    const original = "https://github.com/xiaofeichangwan/hymhidns/releases/latest/download/youxuan-desktop-1.3.5-portable.exe";
    const dest = path.join(dir, "new.exe");
    const ok = await updater.downloadAndVerify(original, goodHash, dest, { mirrorPrefix: url + "/mirror/" });
    assert.equal(ok.ok, true);
    assert.equal(fs.readFileSync(dest).toString(), payload.toString());
    assert.equal(seen[0], "/mirror/" + original, "应该请求镜像拼出来的地址");

    const dest2 = path.join(dir, "bad.exe");
    const bad = await updater.downloadAndVerify(original, "0".repeat(64), dest2, { mirrorPrefix: url + "/mirror/" });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, "sha256-mismatch");
    assert.equal(fs.existsSync(dest2), false);

    const dest3 = path.join(dir, "bad-mirror.exe");
    const badMirror = await updater.downloadAndVerify(original, goodHash, dest3, { mirrorPrefix: "ftp://x" });
    assert.equal(badMirror.ok, false);
    assert.equal(badMirror.error, "bad-mirror-prefix");
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
