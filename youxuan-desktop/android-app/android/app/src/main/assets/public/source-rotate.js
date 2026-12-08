/**
 * source-rotate.js — 下载源 / 拉取源的 429 轮换（1.3.17，P1-4）
 *
 * 借鉴 CFST-GUI v2.2.8 的「多测速地址 429 自动轮换」想法，代码完全原创：
 *   • 一个源返回 HTTP 429（限流）时不重试同一个源，直接切到列表里的下一个；
 *   • 单源 429 不中断整批，只有全部源都失败才返回失败；
 *   • 每次轮换给一句能看懂的日志（哪个源、什么状态、换到哪个）。
 *
 * 纯函数 / UMD：node 测试可以直接 require，渲染器用 <script> 加载后
 * window.__yxSrcRotate 可用。真正的拉取动作由调用方注入（fetch / http）。
 */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__yxSrcRotate = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var RATE_LIMIT = 429;

  var DEFAULT_DOWNLOAD_URLS = [
    "https://speed.cloudflare.com/__down?bytes={bytes}",
    "https://st.net24.de5.net/512m"
  ];

  function isRateLimited(status) {
    return Number(status) === RATE_LIMIT;
  }

  /** 把 URL 模板变成实际地址：{bytes} 是占位符；没有占位符就原样用（如 /512m）。 */
  function expandUrl(url, bytes) {
    var s = String(url == null ? "" : url);
    if (!s) return "";
    if (s.indexOf("{bytes}") >= 0) return s.split("{bytes}").join(String(bytes));
    return s;
  }

  /** 解析成主进程下载要用的 {url, host, path, label}；非法地址返回 null。 */
  function parseSource(url, bytes, label) {
    var full = expandUrl(url, bytes);
    if (!full) return null;
    var host = "";
    var pathAndQuery = "";
    try {
      var u = new URL(full);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      host = u.hostname;
      pathAndQuery = (u.pathname || "/") + (u.search || "");
    } catch (e) {
      return null;
    }
    if (!host) return null;
    return {
      url: full,
      host: host,
      path: pathAndQuery,
      label: label || host
    };
  }

  function normalizeDownloadSources(urls, bytes, labels) {
    var list = Array.isArray(urls) && urls.length ? urls : DEFAULT_DOWNLOAD_URLS;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      var raw = item && typeof item === "object" ? item.url : item;
      var lab = item && typeof item === "object" ? item.label : (labels && labels[i]);
      var p = parseSource(raw, bytes, lab);
      if (p) out.push(p);
    }
    return out;
  }

  function labelOf(src) {
    return (src && (src.label || src.host || src.url)) || "未知源";
  }

  /** 统一的轮换日志文案（拉取源和下载源共用）。 */
  function rotationMessage(from, to, status) {
    return "源 " + labelOf(from) + " 返回 HTTP " + (status || RATE_LIMIT) +
      "（限流），轮换到下一个源：" + (to ? labelOf(to) : "（没有更多源了）");
  }

  /**
   * 从 startIndex 开始按顺序尝试 sources。
   * attempt(source, index) 必须返回 Promise<{ok, status, ...}>；429 由这里判断并轮换。
   * 返回 {ok, source, result, attempts, rotations}：
   *   attempts = [{url, status, error}]，rotations = [日志字符串]。
   */
  function rotateOn429(sources, attempt, opts) {
    var list = Array.isArray(sources) ? sources : [];
    var o = opts || {};
    var log = typeof o.log === "function" ? o.log : function () {};
    var enabled = o.rotateOn429 !== false;
    var attempts = [];
    var rotations = [];
    var i = 0;

    function next() {
      if (i >= list.length) {
        return Promise.resolve({ ok: false, source: null, result: null, attempts: attempts, rotations: rotations, error: "all-sources-failed" });
      }
      var src = list[i];
      var idx = i++;
      return Promise.resolve()
        .then(function () { return attempt(src, idx); })
        .catch(function (e) { return { ok: false, error: (e && e.message) || String(e) }; })
        .then(function (res) {
          var status = res && typeof res.status === "number" ? res.status : null;
          attempts.push({ url: src.url, status: status, error: (res && res.error) || null });
          if (res && res.ok) {
            return { ok: true, source: src, result: res, attempts: attempts, rotations: rotations };
          }
          if (enabled && isRateLimited(status) && i < list.length) {
            var msg = rotationMessage(src, list[i], status);
            rotations.push(msg);
            log(msg);
            return next();
          }
          return { ok: false, source: src, result: res, attempts: attempts, rotations: rotations, error: (res && res.error) || ("HTTP " + status) };
        });
    }

    return next();
  }

  return {
    RATE_LIMIT: RATE_LIMIT,
    DEFAULT_DOWNLOAD_URLS: DEFAULT_DOWNLOAD_URLS,
    isRateLimited: isRateLimited,
    expandUrl: expandUrl,
    parseSource: parseSource,
    normalizeDownloadSources: normalizeDownloadSources,
    rotationMessage: rotationMessage,
    rotateOn429: rotateOn429
  };
});
