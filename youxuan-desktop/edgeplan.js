/**
 * edgeplan.js — 边缘池与主力候选的分离规则（1.3.17，P0-2）
 *
 * v30 的边缘池语义：首轮失败但上轮是好 IP / 已在池里的候选，进精测补测；
 * 池内 IP 每轮强制重测 5 次，失败 ≤1 次晋升、≥2 次淘汰。
 *
 * 1.3.17 起把这些 IP 从「主力候选 / Top N」里彻底摘出来：
 *   • 候选数只算用户给的条目（粘 15 条就是 15 条），边缘池不再偷偷加进去；
 *   • 边缘池单独跑一轮重测，结果只进「边缘区」，不进 results / 导出 / Top N；
 *   • traceTop 只验保留名单，保留名单里永远没有边缘行。
 *
 * 纯函数 / UMD：node 测试 require，渲染器 <script> 加载后 window.__yxEdgePlan。
 */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__yxEdgePlan = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var EDGE_MAX_POOL = 200;
  var EDGE_MAX_CANDIDATES = 100;
  var EDGE_RETEST_PROBES = 5;   /* 1.3.17 起边缘区独立重测 5 次（不进主力候选的 3 次采样；旧 v30「首轮+4 次补测」已删） */
  var EDGE_PROMOTE_MAX_FAILS = 1;
  var EDGE_DROP_MIN_FAILS = 2;

  function edgeIpSet(edgePool) {
    var set = Object.create(null);
    (Array.isArray(edgePool) ? edgePool : []).forEach(function (e) {
      if (e && typeof e.ip === "string" && e.ip) set[e.ip] = true;
    });
    return set;
  }

  /**
   * 主力候选与边缘重测分开：
   *   targets 原样返回（不往里面塞池内 IP，候选数就是用户给的条目数）；
   *   retest 是池内、且不在 targets 里的条目（已经在 targets 里的按主力候选测，
   *   不重复测两遍）；edgeInTargets 用于日志说明。
   */
  function partition(entries, edgePool) {
    var targets = Array.isArray(entries) ? entries.slice() : [];
    var inTargets = Object.create(null);
    targets.forEach(function (e) { if (e && e.ip) inTargets[e.ip] = true; });
    var retest = [];
    var edgeInTargets = [];
    (Array.isArray(edgePool) ? edgePool : []).forEach(function (e) {
      if (!e || !e.ip) return;
      if (inTargets[e.ip]) edgeInTargets.push(e.ip);
      else retest.push(e);
    });
    return { targets: targets, retest: retest, edgeInTargets: edgeInTargets };
  }

  /** 主流程里“首轮失败但上轮是好 IP / 已在边缘池”的候选（仍进主力精测，不改 v30 语义） */
  function edgeCandidates(records, prevGood, edgeSet, limit) {
    var out = [];
    var max = Math.max(0, limit == null ? EDGE_MAX_CANDIDATES : limit);
    (records || []).forEach(function (r) {
      if (out.length >= max) return;
      if (!r || r.ok) return;
      if ((prevGood && prevGood[r.ip]) || (edgeSet && edgeSet[r.ip])) out.push(r);
    });
    return out;
  }

  /**
   * 一次边缘重测的判定：samples 里每个数字算一次成功探测，fail 是并行累计的失败次数。
   * 返回 {att, fail, ok, promoted, dropped, med}。
   * 口径沿用 v30：5 次里失败 ≤1 晋升；失败 ≥2 淘汰；没有测满不算判定（neutral）。
   */
  function classifyRetest(samples, extraFails, probes) {
    var list = Array.isArray(samples) ? samples.filter(function (v) { return typeof v === "number" && isFinite(v); }) : [];
    var att = Math.max(0, probes == null ? EDGE_RETEST_PROBES : probes);
    var fail = Math.max(0, Math.round(Number(extraFails) || 0));
    var ok = list.length > 0;
    var measured = list.length + fail;
    var promoted = measured >= att && fail <= EDGE_PROMOTE_MAX_FAILS;
    var dropped = measured >= att && fail >= EDGE_DROP_MIN_FAILS;
    var med = null;
    if (list.length) {
      var s = list.slice().sort(function (a, b) { return a - b; });
      var m = Math.floor(s.length / 2);
      med = s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
    }
    return { att: measured, fail: fail, ok: ok, promoted: promoted, dropped: dropped, med: med };
  }

  /**
   * 把一次重测结果并进边缘池：
   *   promoted → 池里保留（edgePromoted=true，下轮继续重测，v30 原样）；
   *   dropped  → 从池里删掉；
   *   其余      → 保留并刷新样本。
   * observations: [{ip, samples, fail, probes}]。
   * 返回 {pool, rows}；rows 是给「边缘区」展示的行（含状态）。
   */
  function applyOutcome(edgePool, observations, nowIso) {
    var pool = (Array.isArray(edgePool) ? edgePool : []).map(function (e) { return Object.assign({}, e); });
    var rows = [];
    var byIp = Object.create(null);
    pool.forEach(function (e, i) { if (e && e.ip) byIp[e.ip] = i; });
    (Array.isArray(observations) ? observations : []).forEach(function (o) {
      if (!o || !o.ip) return;
      var c = classifyRetest(o.samples, o.fail, o.probes);
      var row = {
        ip: o.ip,
        region: o.region || null,
        carrier: o.carrier || null,
        port: typeof o.port === "number" ? o.port : null,
        att: c.att,
        fail: c.fail,
        avg: c.med,
        samples: (o.samples || []).slice(),
        at: nowIso || new Date().toISOString(),
        status: c.promoted ? "promoted" : (c.dropped ? "dropped" : "retest"),
        promoted: c.promoted,
        dropped: c.dropped
      };
      rows.push(row);
      if (c.dropped) {
        if (byIp[o.ip] != null) {
          pool[byIp[o.ip]] = null;
          delete byIp[o.ip];
        }
        return;
      }
      if (byIp[o.ip] != null) {
        var cur = pool[byIp[o.ip]];
        cur.region = row.region || cur.region || null;
        cur.carrier = row.carrier || cur.carrier || null;
        cur.port = row.port;
        cur.att = row.att;
        cur.fail = row.fail;
        cur.samples = row.samples.slice();
        cur.at = row.at;
        cur.edgePromoted = c.promoted;
      } else {
        pool.push({
          ip: row.ip, region: row.region, carrier: row.carrier, port: row.port,
          att: row.att, fail: row.fail, samples: row.samples.slice(), at: row.at,
          edgePromoted: c.promoted
        });
      }
    });
    pool = pool.filter(Boolean);
    if (pool.length > EDGE_MAX_POOL) pool = pool.slice(pool.length - EDGE_MAX_POOL);
    return { pool: pool, rows: rows };
  }

  /** 边缘行永远不进保留名单 / Top N / 导出 */
  function isEdgeRow(r) {
    return !!(r && (r.edge || r.edgePromoted || r.edgeStatus));
  }

  /** traceTop 的名单：保留名单里剔掉边缘行（双保险；results 本身也不该有边缘行） */
  function traceableTop(list, n) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (r) {
      if (out.length >= (n || out.length + 1)) return;
      if (!r || isEdgeRow(r)) return;
      out.push(r);
    });
    if (n != null) out = out.slice(0, Math.max(0, n));
    return out;
  }

  /** 失败行（本轮没有 ok 的候选），用于“失败行 > 阈值自动重跑一次” */
  function failedRows(records) {
    var out = [];
    (records || []).forEach(function (r) {
      if (r && !r.ok) out.push(r);
    });
    return out;
  }

  return {
    EDGE_MAX_POOL: EDGE_MAX_POOL,
    EDGE_MAX_CANDIDATES: EDGE_MAX_CANDIDATES,
    EDGE_RETEST_PROBES: EDGE_RETEST_PROBES,
    EDGE_PROMOTE_MAX_FAILS: EDGE_PROMOTE_MAX_FAILS,
    EDGE_DROP_MIN_FAILS: EDGE_DROP_MIN_FAILS,
    edgeIpSet: edgeIpSet,
    partition: partition,
    edgeCandidates: edgeCandidates,
    classifyRetest: classifyRetest,
    applyOutcome: applyOutcome,
    isEdgeRow: isEdgeRow,
    traceableTop: traceableTop,
    failedRows: failedRows
  };
});
