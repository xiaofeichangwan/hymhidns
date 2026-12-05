/**
 * updater.js — 应用内检查更新（原创代码）
 *
 * 功能想法借鉴 CFST-GUI 的“在线自更新”（查清单、按平台匹配安装包、下载后 SHA256
 * 校验），代码全部原创。清单是我们自己托管的一份 manifest JSON（GitHub Pages），
 * 安装包本体放在 GitHub Releases 上（不再用 CF R2 的 pub-*.r2.dev）。
 *
 * 清单格式（每平台一条）：
 *   {
 *     "app": "youxuan-desktop",
 *     "updatedAt": "2026-12-04T00:00:00+08:00",
 *     "windows": { "version": "1.1.0", "downloadUrl": "https://…/youxuan-desktop-1.1.0-portable.exe",
 *                  "sha256": "<64 位十六进制>", "releaseNotes": "…", "minVersion": "1.0.0" },
 *     "android": { ... 同样结构 ... }
 *   }
 * 默认清单地址：https://hym.hidns.vip/youxuan-desktop/updates.json
 * （清单本身还要部署到这个地址才会生效；没部署之前检查更新会报“清单拉不到”。）
 * 托管位置（2026-12-05 起）：清单走 GitHub Pages（hym.hidns.vip 就是本仓 Pages），
 * 安装包走 GitHub Releases（/releases/latest/download/<资产名>，资产名由
 * ci/workflow-ci-and-build.yml 的 release job 决定：youxuan-desktop-{版本}-portable.exe、
 * youxuan-android-{版本}-debug.apk）。不再用 CF R2 的 pub-*.r2.dev。
 * 两处都可覆盖，换域名不用重新编包：
 *   - 清单地址：渲染器设置里的「更新清单地址」传给 checkForUpdate；
 *   - 下载镜像/加速前缀：渲染器设置里的「下载镜像前缀」传给 downloadAndVerify 的
 *     opts.mirrorPrefix。写法两种：含 {url} 占位符就替换，否则当成前缀拼接
 *     （如 https://ghproxy.example.com/ + https://github.com/…）。
 *
 * 安全规则（写死，不可绕过）：
 *   1. 只接受 https 清单地址（本机回环 http://127.0.0.1 / localhost 例外，
 *      只为开发自测）；下载地址同样只接受 https（回环例外）。
 *   2. 下载完必须先算 SHA256，和清单里的值逐字节比对；对不上就删掉文件、
 *      报错，绝不安装、绝不留档。
 *   3. 桌面版是 portable exe：electron-updater 不会自动更新 portable，
 *      所以这里只把新 exe 下载下来，由用户自己关闭旧版、双击新版启动——
 *      不在报告里假装它是自动替换的。
 *      保存位置（2026-12-04 修，见 resolveUpdateSaveDir）：portable 运行时
 *      会把 exe 解压到临时目录再运行，旧代码用 path.dirname(process.execPath)
 *      导致新版 exe 落在临时目录、退出就被清掉（Lei 1.3.1→1.3.2 应用内更新
 *      就这么丢了）。现在打包形态优先用 electron-builder 设的
 *      PORTABLE_EXECUTABLE_DIR（portable exe 所在目录，即 Lei 的 youxuan
 *      文件夹），没有它时回退到系统下载目录；再也不用 execPath 所在目录。
 *   4. minVersion：清单里写了“低于这个版本不能直接升”，就拒绝并提示
 *      手动重装，而不是悄悄装一个可能跑不起来的包。
 */
"use strict";

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");

const DEFAULT_MANIFEST_URL = "https://hym.hidns.vip/youxuan-desktop/updates.json";
const MANIFEST_TIMEOUT_MS = 15000;
const DOWNLOAD_TIMEOUT_MS = 180000;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024; // 512 MB 上限，防清单被篡改后拉个超大文件

/* ================= 版本比较（semver 风格） ================= */

/**
 * 比较两个版本号。返回 -1（a < b）、0（相等）、1（a > b）；任一非法返回 null。
 * 规则：允许前导 "v" 与空白；忽略构建元数据（+...）；先比数字段（1.10 > 1.9），
 * 再比预发布段（无预发布 > 有预发布；alpha < beta < rc；数字段按数值比，
 * 字母段按字典比；前缀相同时段数少的更小）。
 */
function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < Math.max(pa.core.length, pb.core.length); i++) {
    const x = pa.core[i] || 0;
    const y = pb.core[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1; // 1.0.0 > 1.0.0-alpha
  if (pb.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    if (i >= pa.pre.length) return -1; // 前缀相同，段数少的更小
    if (i >= pb.pre.length) return 1;
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn) return -1; // 数字段 < 字母段
    if (yn) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function parseVersion(v) {
  if (typeof v !== "string") return null;
  let s = v.trim().replace(/^[vV]/, "");
  if (!s) return null;
  const plus = s.indexOf("+");
  if (plus >= 0) s = s.slice(0, plus); // 丢弃构建元数据
  const dash = s.indexOf("-");
  let coreStr = s;
  let preStr = "";
  if (dash >= 0) {
    coreStr = s.slice(0, dash);
    preStr = s.slice(dash + 1);
  }
  if (!coreStr) return null;
  const coreParts = coreStr.split(".");
  const core = [];
  for (const p of coreParts) {
    if (!/^\d+$/.test(p)) return null;
    core.push(Number(p));
  }
  if (core.length === 0) return null;
  const pre = preStr ? preStr.split(".").filter((x) => x !== "") : [];
  for (const p of pre) {
    if (!/^[0-9A-Za-z-]+$/.test(p)) return null;
  }
  return { core, pre };
}

/* ================= 清单校验 ================= */

function isAllowedUrl(u) {
  if (typeof u !== "string") return false;
  let parsed;
  try {
    parsed = new URL(u);
  } catch (e) {
    return false;
  }
  if (parsed.protocol === "https:") return true;
  // 回环 http 只为开发自测放行
  if (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")) return true;
  return false;
}

function isSha256Hex(s) {
  return typeof s === "string" && /^[0-9a-fA-F]{64}$/.test(s);
}

/**
 * 拼接下载镜像/加速前缀。规则（纯函数，可单测）：
 *   1. 前缀为空 → 原地址不变（默认走 GitHub Releases）；
 *   2. 前缀里含 {url} 占位符 → 替换（如 "https://mirror.example.com/{url}"）；
 *   3. 否则当前缀拼接：去掉前缀末尾的 /，再接 "/" + 原地址
 *      （如 "https://ghproxy.example.com" + "https://github.com/…"）。
 * 前缀本身不是 http(s) 时返回 null（调用方报错，不静默回退——
 * 用户填了镜像却静默走直连，会让人以为镜像生效了）。
 */
function applyMirrorPrefix(url, mirrorPrefix) {
  if (typeof url !== "string" || !url) return null;
  const prefix = typeof mirrorPrefix === "string" ? mirrorPrefix.trim() : "";
  if (!prefix) return url;
  if (!isAllowedUrl(prefix.split("{url}").join("x"))) return null;
  if (prefix.indexOf("{url}") >= 0) {
    const out = prefix.split("{url}").join(url);
    return isAllowedUrl(out) ? out : null;
  }
  const base = prefix.replace(/\/+$/, "");
  if (!base) return url;
  const out = base + "/" + url;
  return isAllowedUrl(out) ? out : null;
}

/**
 * 校验清单里某平台的一条记录。返回 { ok:true, entry } 或 { ok:false, error }。
 * entry 字段：version / downloadUrl / sha256 / releaseNotes（可空）/ minVersion（可空）。
 */
function parseManifestEntry(obj, platform) {
  if (!obj || typeof obj !== "object") return { ok: false, error: "manifest-not-object" };
  const entry = obj[platform];
  if (!entry || typeof entry !== "object") return { ok: false, error: "manifest-no-" + platform };
  if (typeof entry.version !== "string" || compareVersions(entry.version, "0") === null) {
    return { ok: false, error: "manifest-bad-version" };
  }
  if (!isAllowedUrl(entry.downloadUrl)) return { ok: false, error: "manifest-bad-download-url" };
  if (!isSha256Hex(entry.sha256)) return { ok: false, error: "manifest-bad-sha256" };
  if (entry.minVersion !== undefined && (typeof entry.minVersion !== "string" || compareVersions(entry.minVersion, "0") === null)) {
    return { ok: false, error: "manifest-bad-min-version" };
  }
  return {
    ok: true,
    entry: {
      version: entry.version.trim(),
      downloadUrl: entry.downloadUrl,
      sha256: entry.sha256.toLowerCase(),
      releaseNotes: typeof entry.releaseNotes === "string" ? entry.releaseNotes : "",
      minVersion: typeof entry.minVersion === "string" ? entry.minVersion.trim() : "",
    },
  };
}

/* ================= 联网（electron.net 优先，Node https/http 兜底） =================
 *
 * 为什么用 electron.net（1.3.8，Lei 在 Windows 实测）：Node 原生 https.get 不走
 * 系统代理。国内用户开了 v2rayN / Clash 的系统代理，点「下载更新」时下载器仍然
 * 直连 GitHub，于是 read ECONNRESET。Electron 的 net 模块走 Chromium 网络栈，
 * 默认读系统代理（和窗口里的 fetch 一致），所以主进程里优先用它。
 *
 * 选择顺序：
 *   1. deps.net 注入（单元测试的 mock；test/updater-net.test.js）
 *   2. process.versions.electron 存在 → require("electron").net
 *   3. 其余（纯 Node 测试 / 非 Electron）→ https/http
 * 两条路径的规则完全一致：只跟随 ≤ 5 次重定向、只收 200、有超时、有字节上限。
 * SHA256 校验在两条路径外面做，跟传输层无关。
 */

const MAX_REDIRECTS = 5;

function resolveNetModule(deps) {
  if (deps && deps.forceNode) return null;
  if (deps && deps.net) return deps.net;
  if (process.versions && process.versions.electron) {
    try {
      const electron = require("electron");
      if (electron && electron.net && typeof electron.net.request === "function") return electron.net;
    } catch (e) { /* 非主进程 / 精简环境：回退 Node */ }
  }
  return null;
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== "object") return undefined;
  const v = headers[name] !== undefined ? headers[name] : headers[String(name).toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

/** 把 Electron IncomingMessage / Node 响应里的一块数据统一成 Buffer */
function toBufferChunk(d) {
  return Buffer.isBuffer(d) ? d : Buffer.from(d);
}

/**
 * electron.net 取整个响应体（清单用）。
 * net.request 的 redirect:"manual" 会在每次重定向时发 redirect 事件，必须同步调
 * followRedirect() 才会继续；这样重定向次数由我们数，不会被 Chromium 默认的 20 次
 * 悄悄跟到底。超时是「空闲超时」：每收到数据重新计时（94MB 慢速下载不会被总时长误杀）。
 */
function netFetchBuffer(net, url, timeoutMs, maxBytes) {
  return new Promise((resolve, reject) => {
    const ctx = { redirects: 0, settled: false, req: null, timer: null, timedOut: false };
    const done = (err, val) => {
      if (ctx.settled) return;
      ctx.settled = true;
      if (ctx.timer) { clearTimeout(ctx.timer); ctx.timer = null; }
      if (err) { try { if (ctx.req) ctx.req.abort(); } catch (e) { /* ignore */ } reject(err); return; }
      resolve(val);
    };
    const kick = () => {
      if (ctx.timer) clearTimeout(ctx.timer);
      ctx.timer = setTimeout(() => { ctx.timedOut = true; done(new Error("timeout")); }, timeoutMs);
    };
    try {
      ctx.req = net.request({ url, method: "GET", redirect: "manual" });
    } catch (e) {
      done(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    const req = ctx.req;
    kick();
    req.on("redirect", () => {
      ctx.redirects += 1;
      if (ctx.redirects > MAX_REDIRECTS) { done(new Error("too-many-redirects")); return; }
      try { req.followRedirect(); kick(); } catch (e) { done(e); }
    });
    req.on("response", (res) => {
      if (res.statusCode !== 200) { done(new Error("http-" + res.statusCode)); return; }
      kick();
      const chunks = [];
      let total = 0;
      res.on("data", (d) => {
        const buf = toBufferChunk(d);
        total += buf.length;
        if (total > maxBytes) { done(new Error("too-large")); return; }
        chunks.push(buf);
        kick();
      });
      res.on("end", () => done(null, Buffer.concat(chunks)));
      res.on("aborted", () => done(new Error(ctx.timedOut ? "timeout" : "aborted")));
      res.on("error", (e) => done(e));
    });
    req.on("error", (e) => done(e));
    req.on("abort", () => done(new Error(ctx.timedOut ? "timeout" : "aborted")));
    try { req.end(); } catch (e) { done(e); }
  });
}

/** Node https/http 取整个响应体（非 Electron / 测试默认路径） */
function nodeFetchBuffer(url, timeoutMs, maxBytes) {
  return new Promise((resolve, reject) => {
    let redirects = 0;
    const go = (u) => {
      let parsed;
      try {
        parsed = new URL(u);
      } catch (e) {
        reject(new Error("bad-url"));
        return;
      }
      const lib = parsed.protocol === "https:" ? https : parsed.protocol === "http:" ? http : null;
      if (!lib) {
        reject(new Error("bad-protocol"));
        return;
      }
      const req = lib.get(parsed, { timeout: timeoutMs }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (++redirects > MAX_REDIRECTS) {
            req.destroy();
            reject(new Error("too-many-redirects"));
            return;
          }
          res.resume();
          go(new URL(res.headers.location, parsed).toString());
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error("http-" + res.statusCode));
          return;
        }
        const chunks = [];
        let total = 0;
        res.on("data", (d) => {
          total += d.length;
          if (total > maxBytes) {
            req.destroy();
            reject(new Error("too-large"));
            return;
          }
          chunks.push(d);
        });
        res.on("end", () => resolve(Buffer.concat(chunks)));
        res.on("error", reject);
      });
      req.on("timeout", () => {
        req.destroy(new Error("timeout"));
      });
      req.on("error", reject);
    };
    go(url);
  });
}

/**
 * 取整个响应体。deps.net 可注入 mock；不传时在 Electron 主进程用 electron.net，
 * 其余环境用 Node https/http。
 */
function fetchBuffer(url, timeoutMs, maxBytes, deps) {
  const net = resolveNetModule(deps);
  if (net) return netFetchBuffer(net, url, timeoutMs, maxBytes);
  return nodeFetchBuffer(url, timeoutMs, maxBytes);
}

async function fetchManifest(manifestUrl, timeoutMs, deps) {
  const url = manifestUrl || DEFAULT_MANIFEST_URL;
  if (!isAllowedUrl(url)) return { ok: false, error: "manifest-url-not-allowed" };
  let buf;
  try {
    buf = await fetchBuffer(url, timeoutMs || MANIFEST_TIMEOUT_MS, MAX_MANIFEST_BYTES, deps);
  } catch (e) {
    return { ok: false, error: "manifest-fetch-failed:" + (e && e.message ? e.message : "unknown") };
  }
  let obj;
  try {
    obj = JSON.parse(buf.toString("utf8"));
  } catch (e) {
    return { ok: false, error: "manifest-bad-json" };
  }
  return { ok: true, manifest: obj };
}

/**
 * 查一次更新。返回：
 *   { ok:true, updateAvailable:false, currentVersion, latestVersion }
 *   { ok:true, updateAvailable:true, currentVersion, latestVersion, downloadUrl, sha256, releaseNotes, minVersion }
 *   { ok:false, error }（清单拉不到、格式不对、当前版本低于 minVersion 时走这里）
 */
async function checkForUpdate(manifestUrl, platform, currentVersion, deps) {
  if (compareVersions(currentVersion, "0") === null) return { ok: false, error: "bad-current-version" };
  const fetched = await fetchManifest(manifestUrl, undefined, deps);
  if (!fetched.ok) return fetched;
  const parsed = parseManifestEntry(fetched.manifest, platform);
  if (!parsed.ok) return parsed;
  const e = parsed.entry;
  const cmp = compareVersions(e.version, currentVersion);
  if (cmp === null) return { ok: false, error: "manifest-bad-version" };
  if (cmp <= 0) {
    return { ok: true, updateAvailable: false, currentVersion: String(currentVersion).trim(), latestVersion: e.version };
  }
  if (e.minVersion) {
    const minCmp = compareVersions(currentVersion, e.minVersion);
    if (minCmp !== null && minCmp < 0) {
      return { ok: false, error: "update-requires-min-version:" + e.minVersion };
    }
  }
  return {
    ok: true,
    updateAvailable: true,
    currentVersion: String(currentVersion).trim(),
    latestVersion: e.version,
    downloadUrl: e.downloadUrl,
    sha256: e.sha256,
    releaseNotes: e.releaseNotes,
    minVersion: e.minVersion,
  };
}

/* ================= 下载保存目录 ================= */

/**
 * 决定新版安装包的保存目录（纯函数，可单测；不要把逻辑埋进 IPC 回调）。
 *   isPackaged：app.isPackaged（true = 打包后的 portable exe 在跑）
 *   env：process.env（只读 PORTABLE_EXECUTABLE_DIR）
 *   downloadsDir：app.getPath("downloads")（系统下载目录）
 *   devDir：开发形态下的保存目录（userData/updates）
 * 打包形态：优先 PORTABLE_EXECUTABLE_DIR（electron-builder portable 会把它设成
 * portable exe 所在目录，是稳定目录）；没有它（或空串）时回退到系统下载目录。
 * 开发形态：直接用 devDir。任何情况下都不返回 execPath 所在目录——portable
 * 运行时的 execPath 在临时解压目录里，退出就被清掉。
 */
function resolveUpdateSaveDir(isPackaged, env, downloadsDir, devDir) {
  if (!isPackaged) return devDir;
  const portable = env && typeof env.PORTABLE_EXECUTABLE_DIR === "string"
    ? env.PORTABLE_EXECUTABLE_DIR.trim()
    : "";
  if (portable) return portable;
  if (typeof downloadsDir === "string" && downloadsDir.trim()) return downloadsDir.trim();
  return devDir;
}

/* ================= 下载 + SHA256 校验 ================= */

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (d) => hash.update(d));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

/**
 * Node https/http 下载到 tmpPath（旧路径，保留在非 Electron / 注入 forceNode 时用）。
 * 返回 { received, total }。失败就抛错，由 downloadAndVerify 统一删 .part。
 */
function nodeDownloadToFile(url, tmpPath, hash, opts) {
  let received = 0;
  let total = null;
  return new Promise((resolve, reject) => {
    let redirects = 0;
    const go = (u) => {
      let parsed;
      try {
        parsed = new URL(u);
      } catch (e) {
        reject(new Error("bad-url"));
        return;
      }
      const lib = parsed.protocol === "https:" ? https : parsed.protocol === "http:" ? http : null;
      if (!lib) {
        reject(new Error("bad-protocol"));
        return;
      }
      const req = lib.get(parsed, { timeout: opts.timeoutMs || DOWNLOAD_TIMEOUT_MS }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (++redirects > MAX_REDIRECTS) {
            req.destroy();
            reject(new Error("too-many-redirects"));
            return;
          }
          res.resume();
          go(new URL(res.headers.location, parsed).toString());
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error("http-" + res.statusCode));
          return;
        }
        const len = Number(res.headers["content-length"]);
        if (Number.isFinite(len) && len > 0) total = len;
        const out = fs.createWriteStream(tmpPath);
        out.on("error", (e) => {
          req.destroy();
          reject(e);
        });
        res.on("data", (d) => {
          received += d.length;
          if (received > MAX_DOWNLOAD_BYTES) {
            req.destroy();
            out.destroy();
            reject(new Error("too-large"));
            return;
          }
          hash.update(d);
          out.write(d);
          if (typeof opts.onProgress === "function") {
            try { opts.onProgress(received, total); } catch (e) { /* 回调异常不中断下载 */ }
          }
        });
        res.on("end", () => out.end(() => resolve({ received, total })));
        res.on("error", (e) => {
          out.destroy();
          reject(e);
        });
      });
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", reject);
    };
    go(url);
  });
}

/**
 * electron.net 下载到 tmpPath（1.3.8：走系统代理，解决国内用户直连 GitHub 被重置）。
 * 除了传输层，其余规则与 nodeDownloadToFile 完全一致：≤ 5 次重定向、只收 200、
 * 字节上限、空闲超时（每收一块重计时）、进度回调。返回 { received, total }。
 */
function netDownloadToFile(net, url, tmpPath, hash, opts) {
  let received = 0;
  let total = null;
  const timeoutMs = opts.timeoutMs || DOWNLOAD_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const ctx = { redirects: 0, settled: false, req: null, timer: null, out: null, timedOut: false };
    const done = (err, val) => {
      if (ctx.settled) return;
      ctx.settled = true;
      if (ctx.timer) { clearTimeout(ctx.timer); ctx.timer = null; }
      if (err) {
        try { if (ctx.out) ctx.out.destroy(); } catch (e) { /* ignore */ }
        try { if (ctx.req) ctx.req.abort(); } catch (e) { /* ignore */ }
        reject(err);
        return;
      }
      resolve(val);
    };
    const kick = () => {
      if (ctx.timer) clearTimeout(ctx.timer);
      ctx.timer = setTimeout(() => { ctx.timedOut = true; done(new Error("timeout")); }, timeoutMs);
    };
    try {
      ctx.req = net.request({ url, method: "GET", redirect: "manual" });
    } catch (e) {
      done(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    const req = ctx.req;
    kick();
    req.on("redirect", () => {
      ctx.redirects += 1;
      if (ctx.redirects > MAX_REDIRECTS) { done(new Error("too-many-redirects")); return; }
      try { req.followRedirect(); kick(); } catch (e) { done(e); }
    });
    req.on("response", (res) => {
      if (res.statusCode !== 200) { done(new Error("http-" + res.statusCode)); return; }
      const len = Number(headerValue(res.headers, "content-length"));
      if (Number.isFinite(len) && len > 0) total = len;
      let out;
      try {
        out = fs.createWriteStream(tmpPath);
      } catch (e) {
        done(e);
        return;
      }
      ctx.out = out;
      out.on("error", (e) => done(e));
      kick();
      res.on("data", (d) => {
        const buf = toBufferChunk(d);
        received += buf.length;
        if (received > MAX_DOWNLOAD_BYTES) { done(new Error("too-large")); return; }
        hash.update(buf);
        out.write(buf);
        if (typeof opts.onProgress === "function") {
          try { opts.onProgress(received, total); } catch (e) { /* 回调异常不中断下载 */ }
        }
        kick();
      });
      res.on("end", () => { out.end(() => done(null, { received, total })); });
      res.on("aborted", () => done(new Error(ctx.timedOut ? "timeout" : "aborted")));
      res.on("error", (e) => done(e));
    });
    req.on("error", (e) => done(e));
    req.on("abort", () => done(new Error(ctx.timedOut ? "timeout" : "aborted")));
    try { req.end(); } catch (e) { done(e); }
  });
}

/**
 * 下载文件并校验 SHA256。先写到 destPath + ".part"，校验通过才改名到 destPath；
 * 校验失败（或下载失败）时删掉临时文件，返回 { ok:false, error }，
 * 目标路径上不留任何文件——绝不安装未校验的文件。
 * opts: { timeoutMs, onProgress(receivedBytes, totalBytes|null) }
 */
async function downloadAndVerify(url, expectedSha256, destPath, opts) {
  opts = opts || {};
  if (!isAllowedUrl(url)) return { ok: false, error: "download-url-not-allowed" };
  if (!isSha256Hex(expectedSha256)) return { ok: false, error: "bad-expected-sha256" };
  if (typeof destPath !== "string" || !destPath) return { ok: false, error: "bad-dest-path" };
  /* 镜像/加速前缀（可选）：只改实际请求的地址，SHA256 校验照旧，
     对不上照样删文件——镜像换了内容也过不了校验 */
  let fetchUrl = url;
  if (opts.mirrorPrefix) {
    const mirrored = applyMirrorPrefix(url, opts.mirrorPrefix);
    if (!mirrored) return { ok: false, error: "bad-mirror-prefix" };
    fetchUrl = mirrored;
  }
  const dir = path.dirname(destPath);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    return { ok: false, error: "mkdir-failed:" + (e && e.message ? e.message : "unknown") };
  }
  const tmpPath = destPath + ".part";
  try {
    fs.unlinkSync(tmpPath);
  } catch (e) { /* 不存在就忽略 */ }

  const hash = crypto.createHash("sha256");
  let received = 0;
  let total = null;
  try {
    const net = resolveNetModule(opts);
    const r = net
      ? await netDownloadToFile(net, fetchUrl, tmpPath, hash, opts)
      : await nodeDownloadToFile(fetchUrl, tmpPath, hash, opts);
    received = r.received;
    total = r.total;
  } catch (e) {
    try { fs.unlinkSync(tmpPath); } catch (e2) { /* ignore */ }
    return { ok: false, error: "download-failed:" + (e && e.message ? e.message : "unknown") };
  }

  const actual = hash.digest("hex");
  if (actual !== expectedSha256.toLowerCase()) {
    try { fs.unlinkSync(tmpPath); } catch (e) { /* ignore */ }
    return { ok: false, error: "sha256-mismatch" };
  }
  try {
    fs.renameSync(tmpPath, destPath);
  } catch (e) {
    try { fs.unlinkSync(tmpPath); } catch (e2) { /* ignore */ }
    return { ok: false, error: "rename-failed:" + (e && e.message ? e.message : "unknown") };
  }
  return { ok: true, path: destPath, bytes: received, sha256: actual };
}

module.exports = {
  DEFAULT_MANIFEST_URL,
  compareVersions,
  parseVersion,
  parseManifestEntry,
  fetchManifest,
  checkForUpdate,
  sha256File,
  downloadAndVerify,
  resolveUpdateSaveDir,
  isAllowedUrl,
  isSha256Hex,
  applyMirrorPrefix,
  fetchBuffer,
  resolveNetModule,
};
