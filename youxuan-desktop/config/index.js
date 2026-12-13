/**
 * config/index.js — 在线优选的唯一配置入口（1.3.17，P0-1）
 *
 * 为什么要有这一层：以前测试/CI/渲染器各自写死本机路径（GH_WORKFLOW、WEB_PATH、
 * REPO_ROOTS 这类环境变量散在六个文件里），换台机器同步一次就被覆盖；版本与阈值
 * 也散落在断言和常量里。现在：
 *
 *   • 仓库/Web/构建产物路径只在 config/paths 里拼一次，测试和 CI 都 require 这里；
 *   • 运行阈值（失败行重跑、自动巡检）、下载源、WebDAV 默认值都在 config/app.json；
 *   • 环境变量只在这一层读取（YOUXUAN_* 前缀；WEB_PATH 是历史兼容名，只在这里认）；
 *   • 仓库里只放安全默认值：WebDAV 地址/账号/密码为空，下载源是公开的 CF 端点。
 *
 * 这个文件跑在 Node 侧（测试 / CI / Electron 主进程 / preload），浏览器渲染器
 * 不直接 require；preload 会把 runtime 配置挂到 window.youxuanNative.appConfig。
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const APP_JSON = path.join(__dirname, "app.json");

function readAppConfig() {
  try {
    const raw = fs.readFileSync(APP_JSON, "utf8");
    const d = JSON.parse(raw);
    return d && typeof d === "object" && !Array.isArray(d) ? d : {};
  } catch (e) {
    /* 打包后配置缺失也不让应用起不来：调用方会用自己的安全默认值兜底。 */
    return {};
  }
}

function envStr(name) {
  const v = process.env[name];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function envInt(name, fallback) {
  const v = envStr(name);
  if (v == null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

function envBool(name, fallback) {
  const v = envStr(name);
  if (v == null) return fallback;
  return /^(1|true|yes|on)$/i.test(v);
}

function envList(name) {
  const v = envStr(name);
  if (v == null) return null;
  return v.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
}

/* 仓库根：默认是本文件的上两级（youxuan-desktop/config → 仓库根）。
   YOUXUAN_REPO_ROOT 只在测试/CI 想指向另一份 checkout 时用。 */
const repoRoot = path.resolve(envStr("YOUXUAN_REPO_ROOT") || path.join(__dirname, "..", ".."));
const desktopRoot = path.join(repoRoot, "youxuan-desktop");

/* 网页版部署文件的路径。历史环境变量 WEB_PATH 只在配置层兼容，
   业务代码和测试一律用 paths.webHtml，避免再出现“每台机器改一处”。 */
const webHtml =
  envStr("YOUXUAN_WEB_PATH") ||
  envStr("WEB_PATH") ||
  path.join(repoRoot, "youxuan", "index.html");

const activeWorkflow =
  envStr("YOUXUAN_ACTIVE_WORKFLOW") ||
  path.join(repoRoot, ".github", "workflows", "ci-and-build.yml");

const paths = {
  repoRoot,
  desktopRoot,
  rendererHtml: path.join(desktopRoot, "renderer", "index.html"),
  rendererJs: path.join(desktopRoot, "renderer", "desktop.js"),
  desktopHtml: path.join(desktopRoot, "index.html"),
  desktopJs: path.join(desktopRoot, "desktop.js"),
  tracehuntJs: path.join(desktopRoot, "tracehunt.js"),
  rendererTracehuntJs: path.join(desktopRoot, "renderer", "tracehunt.js"),
  netrouteJs: path.join(desktopRoot, "netroute.js"),
  probeJs: path.join(desktopRoot, "probe.js"),
  packageJson: path.join(desktopRoot, "package.json"),
  packageLock: path.join(desktopRoot, "package-lock.json"),
  updatesJson: path.join(desktopRoot, "updates.json"),
  readme: path.join(desktopRoot, "README.md"),
  syncRules: path.join(desktopRoot, "SYNC-RULES.md"),
  androidApp: path.join(desktopRoot, "android-app"),
  androidPackageJson: path.join(desktopRoot, "android-app", "package.json"),
  androidPackageLock: path.join(desktopRoot, "android-app", "package-lock.json"),
  androidGradle: path.join(desktopRoot, "android-app", "android", "app", "build.gradle"),
  androidWww: path.join(desktopRoot, "android-app", "www", "index.html"),
  androidAssets: path.join(desktopRoot, "android-app", "android", "app", "src", "main", "assets", "public", "index.html"),
  webHtml,
  webRoot: path.dirname(webHtml),
  ciDir: path.join(repoRoot, "ci"),
  workflowMirror: path.join(repoRoot, "ci", "workflow-ci-and-build.yml"),
  workflowActive: activeWorkflow,
  testDir: path.join(desktopRoot, "test"),
  outDir: path.join(repoRoot, "out"),
};

const app = readAppConfig();
const runtimeIn = app.runtime && typeof app.runtime === "object" ? app.runtime : {};
const downloadIn = app.download && typeof app.download === "object" ? app.download : {};
const webdavIn = app.webdav && typeof app.webdav === "object" ? app.webdav : {};
const attribIn = app.attrib && typeof app.attrib === "object" ? app.attrib : {};

const runtime = {
  retryFailedThreshold: envInt("YOUXUAN_RETRY_FAILED_THRESHOLD", Number.isFinite(+runtimeIn.retryFailedThreshold) ? +runtimeIn.retryFailedThreshold : 5),
  autoRetryMaxRounds: envInt("YOUXUAN_AUTO_RETRY_MAX_ROUNDS", Number.isFinite(+runtimeIn.autoRetryMaxRounds) ? +runtimeIn.autoRetryMaxRounds : 1),
  autoInspect: {
    enabled: envBool("YOUXUAN_AUTO_INSPECT", !!(runtimeIn.autoInspect && runtimeIn.autoInspect.enabled)),
    intervalHours: envInt("YOUXUAN_AUTO_INSPECT_INTERVAL_HOURS", (runtimeIn.autoInspect && Number.isFinite(+runtimeIn.autoInspect.intervalHours)) ? +runtimeIn.autoInspect.intervalHours : 6),
    failedRowThreshold: envInt("YOUXUAN_AUTO_INSPECT_FAILED_THRESHOLD", (runtimeIn.autoInspect && Number.isFinite(+runtimeIn.autoInspect.failedRowThreshold)) ? +runtimeIn.autoInspect.failedRowThreshold : 5),
  },
};

const download = {
  urls: envList("YOUXUAN_DOWNLOAD_URLS") || (Array.isArray(downloadIn.urls) ? downloadIn.urls.slice() : [
    "https://speed.cloudflare.com/__down?bytes={bytes}",
    "https://st.net24.de5.net/512m",
  ]),
  rotateOn429: envBool("YOUXUAN_DOWNLOAD_ROTATE_ON_429", downloadIn.rotateOn429 !== false),
  bytes: envInt("YOUXUAN_DOWNLOAD_BYTES", Number.isFinite(+downloadIn.bytes) ? +downloadIn.bytes : 5242880),
  shards: envInt("YOUXUAN_DOWNLOAD_SHARDS", Number.isFinite(+downloadIn.shards) ? +downloadIn.shards : 4),
  timeoutMs: envInt("YOUXUAN_DOWNLOAD_TIMEOUT_MS", Number.isFinite(+downloadIn.timeoutMs) ? +downloadIn.timeoutMs : 15000),
  /* 1.3.18（cfnb 93686242 的 BANDWIDTH_NODE_INTERVAL，部分同步）：相邻两个 IP 下载测速之间的间隔，0 = 不节流 */
  nodeIntervalMs: envInt("YOUXUAN_DOWNLOAD_NODE_INTERVAL_MS", Number.isFinite(+downloadIn.nodeIntervalMs) ? Math.max(0, +downloadIn.nodeIntervalMs) : 0),
};

const webdav = {
  enabled: envBool("YOUXUAN_WEBDAV_ENABLED", !!webdavIn.enabled),
  url: envStr("YOUXUAN_WEBDAV_URL") || (typeof webdavIn.url === "string" ? webdavIn.url : ""),
  username: envStr("YOUXUAN_WEBDAV_USERNAME") || (typeof webdavIn.username === "string" ? webdavIn.username : ""),
  password: envStr("YOUXUAN_WEBDAV_PASSWORD") || (typeof webdavIn.password === "string" ? webdavIn.password : ""),
  remotePath: envStr("YOUXUAN_WEBDAV_REMOTE_PATH") || (typeof webdavIn.remotePath === "string" && webdavIn.remotePath ? webdavIn.remotePath : "youxuan/backup.json"),
  auto: envBool("YOUXUAN_WEBDAV_AUTO", !!webdavIn.auto),
  intervalHours: envInt("YOUXUAN_WEBDAV_INTERVAL_HOURS", Number.isFinite(+webdavIn.intervalHours) ? +webdavIn.intervalHours : 24),
  timeoutMs: envInt("YOUXUAN_WEBDAV_TIMEOUT_MS", Number.isFinite(+webdavIn.timeoutMs) ? +webdavIn.timeoutMs : 20000),
  includeSecrets: envBool("YOUXUAN_WEBDAV_INCLUDE_SECRETS", !!webdavIn.includeSecrets),
};

/* 1.3.18 离线归属（ispip 国内跳归属 + 本地 BGP 起源 ASN 预筛）。
   缓存目录默认在用户主目录下（不写进仓库、不进安装包），env 可换；
   24h 刷新、7 天回退、schema 版本号在 attrib.js 里管。 */
const attrib = {
  cacheDir: envStr("YOUXUAN_ATTRIB_CACHE_DIR") ||
    path.join(os.homedir(), typeof attribIn.cacheDirName === "string" && attribIn.cacheDirName ? attribIn.cacheDirName : ".youxuan-attrib-cache"),
  ttlHours: envInt("YOUXUAN_ATTRIB_TTL_HOURS", Number.isFinite(+attribIn.ttlHours) ? +attribIn.ttlHours : 24),
  fallbackDays: envInt("YOUXUAN_ATTRIB_FALLBACK_DAYS", Number.isFinite(+attribIn.fallbackDays) ? +attribIn.fallbackDays : 7),
  selfCheckMinutes: envInt("YOUXUAN_ATTRIB_SELFCHECK_MINUTES", Number.isFinite(+attribIn.selfCheckMinutes) ? +attribIn.selfCheckMinutes : 30),
  ispipBase: envStr("YOUXUAN_ATTRIB_ISPIP_BASE") || (typeof attribIn.ispipBase === "string" ? attribIn.ispipBase : "https://ispip.clang.cn/"),
  ispipFiles: Array.isArray(attribIn.ispipFiles) ? attribIn.ispipFiles.slice() : [],
  bgpProviders: Array.isArray(attribIn.bgpProviders) ? attribIn.bgpProviders.slice() : [],
  bgpAsns: Array.isArray(attribIn.bgpAsns) ? attribIn.bgpAsns.slice() : [],
};

module.exports = { paths, runtime, download, webdav, attrib, appConfigPath: APP_JSON, readAppConfig };
