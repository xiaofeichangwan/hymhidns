/**
 * test/updater-net.test.js — 1.3.8：更新器走 electron.net（吃系统代理）的单元测试
 *
 * 这里不启动 Electron，也不发真实网络请求：用 deps.net 注入一个假 net 模块，
 * 模拟 net.request 的 redirect / response / abort 事件，验证：
 *   - Electron 环境下默认选 net，非 Electron / forceNode 时回退 Node
 *   - 清单与安装包都走 net 路径，重定向 ≤ 5 次
 *   - 超时（空闲超时）、字节上限、非 200
 *   - 下载后 SHA256 严格校验，错哈希删除文件、不留 .part
 *   - 进度回调
 * 真实 Electron 的系统代理行为属于 Electron smoke / Windows 实机验证的活。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const updater = require("../updater");

/* ---------- 假 electron.net ---------- */

function fakeResponse(statusCode, headers, chunks) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = headers || {};
  setImmediate(() => {
    for (const c of chunks || []) res.emit("data", Buffer.from(c));
    res.emit("end");
  });
  return res;
}

/**
 * handler(req)：收到 req.end() 后调用，自己决定 emit redirect / response / 什么都不发。
 * 返回的 net.requests 保留每个请求，方便断言 followRedirect 次数。
 */
function makeNet(handler) {
  const net = {
    requests: [],
    request(opts) {
      const req = new EventEmitter();
      req.opts = opts;
      req.followed = 0;
      req.aborted = false;
      req.followRedirect = () => {
        req.followed += 1;
        if (typeof req.onFollow === "function") req.onFollow(req.followed);
      };
      req.abort = () => {
        if (req.aborted) return;
        req.aborted = true;
        req.emit("abort");
      };
      req.end = () => {
        setImmediate(() => handler(req, net));
      };
      net.requests.push(req);
      return req;
    },
  };
  return net;
}

function manifestBody(version) {
  return JSON.stringify({
    app: "youxuan-desktop",
    windows: {
      version,
      downloadUrl: "https://example.com/youxuan-desktop-" + version + "-portable.exe",
      sha256: "a".repeat(64),
      releaseNotes: "test",
    },
  });
}

/** 一次性响应（无重定向） */
function respondOnce(body, status) {
  return (req) => {
    req.emit("response", fakeResponse(status || 200, { "content-length": String(Buffer.byteLength(body)) }, [body]));
  };
}

/* ---------- 选择传输层 ---------- */

test("resolveNetModule：注入 net 优先；纯 Node 返回 null；forceNode 强制回退", () => {
  const fake = { request() {} };
  assert.equal(updater.resolveNetModule({ net: fake }), fake);
  assert.equal(updater.resolveNetModule({ net: fake, forceNode: true }), null);
  assert.equal(updater.resolveNetModule(), null);
  assert.equal(updater.resolveNetModule({}), null);
});

/* ---------- 清单：net 路径 ---------- */

test("checkForUpdate：注入 net 时清单走 net.request（GET + redirect:manual），版本比较照常", async () => {
  const net = makeNet(respondOnce(manifestBody("1.4.0")));
  const r = await updater.checkForUpdate("https://example.com/updates.json", "windows", "1.3.8", { net });
  assert.equal(r.ok, true);
  assert.equal(r.updateAvailable, true);
  assert.equal(r.latestVersion, "1.4.0");
  assert.equal(net.requests.length, 1);
  assert.equal(net.requests[0].opts.method, "GET");
  assert.equal(net.requests[0].opts.redirect, "manual", "必须自己数重定向，不能用默认 follow");
  assert.equal(net.requests[0].opts.url, "https://example.com/updates.json");
});

test("net 路径：重定向按 followRedirect 继续，≤5 次时能拿到最终 200", async () => {
  const net = makeNet((req) => {
    req.onFollow = (n) => {
      if (n < 3) setImmediate(() => req.emit("redirect"));
      else req.emit("response", fakeResponse(200, {}, [manifestBody("1.5.0")]));
    };
    req.emit("redirect");
  });
  const r = await updater.checkForUpdate("https://example.com/updates.json", "windows", "1.3.8", { net });
  assert.equal(r.ok, true);
  assert.equal(r.latestVersion, "1.5.0");
  assert.equal(net.requests[0].followed, 3);
});

test("net 路径：重定向超过 5 次直接失败，不无限跟", async () => {
  const net = makeNet((req) => {
    for (let i = 0; i < 6; i++) req.emit("redirect");
  });
  const r = await updater.checkForUpdate("https://example.com/updates.json", "windows", "1.3.8", { net });
  assert.equal(r.ok, false);
  assert.match(r.error, /manifest-fetch-failed:too-many-redirects/);
  assert.equal(net.requests[0].aborted, true, "失败后应 abort 请求");
});

test("net 路径：非 200 报 http-<status>，坏 JSON 报 manifest-bad-json", async () => {
  const nf = makeNet(respondOnce("nope", 404));
  const r1 = await updater.checkForUpdate("https://example.com/updates.json", "windows", "1.3.8", { net: nf });
  assert.equal(r1.ok, false);
  assert.match(r1.error, /http-404/);

  const bad = makeNet(respondOnce("{not json"));
  const r2 = await updater.checkForUpdate("https://example.com/updates.json", "windows", "1.3.8", { net: bad });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, "manifest-bad-json");
});

test("net 路径：空闲超时 → timeout（不挂死，abort 请求）", async () => {
  const net = makeNet(() => { /* 永远不响应 */ });
  await assert.rejects(
    () => updater.fetchBuffer("https://example.com/x", 40, 1024, { net }),
    /timeout/
  );
  assert.equal(net.requests[0].aborted, true);
});

test("net 路径：超过 maxBytes → too-large", async () => {
  const net = makeNet((req) => {
    req.emit("response", fakeResponse(200, {}, ["0123456789", "0123456789"]));
  });
  await assert.rejects(
    () => updater.fetchBuffer("https://example.com/x", 1000, 15, { net }),
    /too-large/
  );
});

/* ---------- 下载 + SHA256：net 路径 ---------- */

test("downloadAndVerify（net）：重定向 + 进度回调 + SHA256 对上才落盘", async () => {
  const payload = Buffer.from("net-download-binary-content");
  const goodHash = crypto.createHash("sha256").update(payload).digest("hex");
  const progress = [];
  const net = makeNet((req) => {
    req.onFollow = () => {
      req.emit("response", fakeResponse(200, { "content-length": String(payload.length) }, [payload]));
    };
    req.emit("redirect");
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-net-upd-"));
  try {
    const dest = path.join(dir, "new.exe");
    const r = await updater.downloadAndVerify("https://example.com/new.exe", goodHash, dest, {
      net,
      onProgress: (received, total) => progress.push([received, total]),
    });
    assert.equal(r.ok, true);
    assert.equal(r.path, dest);
    assert.equal(r.bytes, payload.length);
    assert.equal(fs.readFileSync(dest).toString(), payload.toString());
    assert.equal(fs.existsSync(dest + ".part"), false, "成功后不该留下 .part");
    assert.equal(net.requests[0].followed, 1);
    assert.ok(progress.length >= 1, "应回调进度");
    assert.equal(progress[progress.length - 1][1], payload.length, "总大小来自 content-length");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadAndVerify（net）：SHA256 对不上删文件、目标与 .part 都不留", async () => {
  const payload = Buffer.from("tampered");
  const net = makeNet(respondOnce(payload));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-net-bad-"));
  try {
    const dest = path.join(dir, "bad.exe");
    const r = await updater.downloadAndVerify("https://example.com/bad.exe", "0".repeat(64), dest, { net });
    assert.equal(r.ok, false);
    assert.equal(r.error, "sha256-mismatch");
    assert.equal(fs.existsSync(dest), false);
    assert.equal(fs.existsSync(dest + ".part"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadAndVerify（net）：下载阶段重定向超限 → download-failed，不留文件", async () => {
  const net = makeNet((req) => {
    for (let i = 0; i < 6; i++) req.emit("redirect");
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-net-redir-"));
  try {
    const dest = path.join(dir, "x.exe");
    const r = await updater.downloadAndVerify("https://example.com/x.exe", "a".repeat(64), dest, { net });
    assert.equal(r.ok, false);
    assert.match(r.error, /download-failed:too-many-redirects/);
    assert.equal(fs.existsSync(dest), false);
    assert.equal(fs.existsSync(dest + ".part"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadAndVerify（net）：下载空闲超时 → download-failed:timeout，不留文件", async () => {
  const net = makeNet(() => { /* 不响应 */ });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-net-timeout-"));
  try {
    const dest = path.join(dir, "x.exe");
    const r = await updater.downloadAndVerify("https://example.com/x.exe", "a".repeat(64), dest, {
      net,
      timeoutMs: 40,
    });
    assert.equal(r.ok, false);
    assert.match(r.error, /download-failed:timeout/);
    assert.equal(fs.existsSync(dest), false);
    assert.equal(fs.existsSync(dest + ".part"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadAndVerify：forceNode 时即使注入了 net 也走 Node（回环服务器实测）", async () => {
  const http = require("node:http");
  const payload = Buffer.from("node-path");
  const hash = crypto.createHash("sha256").update(payload).digest("hex");
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-length": String(payload.length) });
    res.end(payload);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = "http://127.0.0.1:" + server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-node-path-"));
  let netCalls = 0;
  const fakeNet = { request() { netCalls += 1; throw new Error("不该走 net"); } };
  try {
    const dest = path.join(dir, "n.bin");
    const r = await updater.downloadAndVerify(base + "/f.bin", hash, dest, { net: fakeNet, forceNode: true });
    assert.equal(r.ok, true);
    assert.equal(netCalls, 0);
    assert.equal(fs.readFileSync(dest).toString(), payload.toString());
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
