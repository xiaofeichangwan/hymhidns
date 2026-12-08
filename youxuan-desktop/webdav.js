/**
 * webdav.js — WebDAV 自动备份（1.3.17 已定项，范围收小）
 *
 * 只备份「设置 + 最优 IP 列表」，不备份全量测速历史（runs / 快照一律不进 payload）。
 * 备份目标与默认值在 config/app.json 的 webdav 块（env 可覆盖，仓库里只留空模板）；
 * 用户在桌面版页填的地址/账号存在本机 DS 里，优先于配置默认值。
 *
 * 安全默认：设置里 token / password / secret / key 一类字段会脱敏（includeSecrets=false），
 * 避免把 Cloudflare Token、DNS Token、Telegram Bot Token 传到第三方 WebDAV。
 *
 * 纯 Node（fetch + Basic Auth），依赖可注入，测试用本地 HTTP 服务器跑。
 */
"use strict";

const config = require("./config");

const BACKUP_FORMAT = "youxuan-backup-v1";
const SECRET_KEY_RE = /(token|password|passwd|secret|apikey|api_key|privatekey|credential|pass$|key$)/i;
const NON_SETTING_KEYS = new Set(["runs", "pool", "poolText", "results", "history", "edgePool", "sources", "logs"]);

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** 设置脱敏：只处理一层（DS 是扁平结构），记录被脱敏的键名，方便用户知道备份缺了什么。 */
function sanitizeSettings(settings, includeSecrets) {
  const src = isPlainObject(settings) ? settings : {};
  const out = {};
  const redacted = [];
  Object.keys(src).forEach((k) => {
    if (NON_SETTING_KEYS.has(k)) return;
    const v = src[k];
    if (!includeSecrets && SECRET_KEY_RE.test(k)) {
      redacted.push(k);
      return;
    }
    if (v === undefined) return;
    out[k] = v;
  });
  return { settings: out, redacted };
}

function pickBestIp(r) {
  if (!r || typeof r.ip !== "string" || !r.ip) return null;
  const row = {
    ip: r.ip,
    port: typeof r.port === "number" ? r.port : (typeof r.port === "string" ? r.port : null),
    region: r.region || null,
    carrier: r.carrier || null,
    avg: typeof r.avg === "number" ? r.avg : null,
    loss: typeof r.fail === "number" ? r.fail : null,
    dl: typeof r.dl === "number" ? r.dl : null,
    score: typeof r.score === "number" ? r.score : null,
    line: r.line || null,
  };
  return row;
}

/**
 * 组装备份 payload：
 *   {app, format, version, at, settings, bestIps, redactedKeys, counts}
 * bestIps 只收保留名单（调用方传 Top N），默认最多 200 条。
 */
function buildBackupPayload(opts) {
  const o = opts || {};
  const san = sanitizeSettings(o.settings, !!o.includeSecrets);
  const list = (Array.isArray(o.bestIps) ? o.bestIps : []).map(pickBestIp).filter(Boolean);
  const max = Math.max(1, Math.min(200, Number.isFinite(+o.maxBestIps) ? Math.round(+o.maxBestIps) : 200));
  return {
    app: "youxuan-desktop",
    format: BACKUP_FORMAT,
    version: typeof o.version === "string" ? o.version : "",
    at: o.at || new Date().toISOString(),
    settings: san.settings,
    bestIps: list.slice(0, max),
    redactedKeys: san.redacted,
    counts: { settings: Object.keys(san.settings).length, bestIps: Math.min(list.length, max) },
  };
}

function isDue(lastAt, intervalHours, nowMs) {
  const iv = Number(intervalHours);
  if (!isFinite(iv) || iv <= 0) return true;
  const last = Date.parse(lastAt || "");
  if (!isFinite(last)) return true;
  return (Number.isFinite(nowMs) ? nowMs : Date.now()) - last >= iv * 3600 * 1000;
}

function joinRemote(base, remotePath) {
  const b = String(base || "").replace(/\/+$/, "");
  const p = String(remotePath || "").replace(/^\/+/, "");
  if (!b) return "";
  return p ? b + "/" + p : b;
}

function resolveConfig(overrides) {
  const o = isPlainObject(overrides) ? overrides : {};
  const pick = (k, fallback) => (o[k] !== undefined && o[k] !== null && o[k] !== "" ? o[k] : fallback);
  return {
    enabled: pick("enabled", config.webdav.enabled) === true || pick("enabled", config.webdav.enabled) === "true",
    url: String(pick("url", config.webdav.url) || "").trim(),
    username: String(pick("username", config.webdav.username) || ""),
    password: String(pick("password", config.webdav.password) || ""),
    remotePath: String(pick("remotePath", config.webdav.remotePath) || "").trim(),
    auto: pick("auto", config.webdav.auto) === true || pick("auto", config.webdav.auto) === "true",
    intervalHours: Number(pick("intervalHours", config.webdav.intervalHours)),
    timeoutMs: Math.max(1000, Math.min(120000, Number(pick("timeoutMs", config.webdav.timeoutMs)) || 20000)),
    includeSecrets: pick("includeSecrets", config.webdav.includeSecrets) === true,
  };
}

/** 校验 WebDAV 地址：只认 http(s)，不允许回环/内网以外？WebDAV 常在 NAS 内网，这里只挡非 http(s) 与空值。 */
function validateConfig(cfg) {
  if (!cfg || !cfg.url) return "没有填写 WebDAV 地址";
  let u;
  try {
    u = new URL(cfg.url);
  } catch (e) {
    return "WebDAV 地址不是合法 URL";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "WebDAV 地址只支持 http/https";
  if (!u.hostname) return "WebDAV 地址缺少主机名";
  return null;
}

/**
 * 上传备份。deps.fetch 可注入（测试）；默认用全局 fetch。
 * 返回 {ok, status, bytes, url, error}；不抛异常，方便 UI 展示。
 */
async function upload(cfg, payload, deps) {
  const bad = validateConfig(cfg);
  if (bad) return { ok: false, status: 0, bytes: 0, url: "", error: bad };
  const body = JSON.stringify(payload);
  const url = joinRemote(cfg.url, cfg.remotePath);
  const fetchImpl = (deps && deps.fetch) || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) return { ok: false, status: 0, bytes: 0, url, error: "当前运行环境没有 fetch" };
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(body, "utf8")),
  };
  if (cfg.username || cfg.password) {
    headers.Authorization = "Basic " + Buffer.from(cfg.username + ":" + cfg.password, "utf8").toString("base64");
  }
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), cfg.timeoutMs) : null;
  try {
    const res = await fetchImpl(url, { method: "PUT", headers: headers, body: body, signal: ctrl ? ctrl.signal : undefined });
    if (timer) clearTimeout(timer);
    const ok = res && (res.ok || res.status === 201 || res.status === 204);
    return {
      ok: !!ok,
      status: res ? res.status : 0,
      bytes: Buffer.byteLength(body, "utf8"),
      url,
      error: ok ? null : ("WebDAV 返回 HTTP " + (res ? res.status : "?")),
    };
  } catch (e) {
    if (timer) clearTimeout(timer);
    return { ok: false, status: 0, bytes: 0, url, error: (e && e.message) || String(e) };
  }
}

async function backup(opts, deps) {
  const o = opts || {};
  const cfg = resolveConfig(Object.assign({}, cfgOverridesFromSettings(o.settings), o.webdav));
  const payload = buildBackupPayload({
    settings: o.settings,
    bestIps: o.bestIps,
    version: o.version,
    includeSecrets: cfg.includeSecrets,
    at: o.at,
  });
  const res = await upload(cfg, payload, deps);
  return Object.assign({ at: payload.at, counts: payload.counts, redactedKeys: payload.redactedKeys }, res);
}

/** 从本机 DS 里取出 WebDAV 相关字段（桌面版页填的值优先于 config 默认）。 */
function cfgOverridesFromSettings(settings) {
  const s = isPlainObject(settings) ? settings : {};
  return {
    url: s.webdavUrl,
    username: s.webdavUser,
    password: s.webdavPass,
    remotePath: s.webdavRemotePath,
    auto: s.webdavAuto,
    intervalHours: s.webdavIntervalHours,
    enabled: s.webdavEnabled,
    includeSecrets: s.webdavIncludeSecrets,
  };
}

module.exports = {
  BACKUP_FORMAT: BACKUP_FORMAT,
  sanitizeSettings: sanitizeSettings,
  buildBackupPayload: buildBackupPayload,
  isDue: isDue,
  joinRemote: joinRemote,
  resolveConfig: resolveConfig,
  validateConfig: validateConfig,
  upload: upload,
  backup: backup,
  cfgOverridesFromSettings: cfgOverridesFromSettings,
};
