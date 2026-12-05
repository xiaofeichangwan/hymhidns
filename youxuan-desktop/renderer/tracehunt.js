/**
 * tracehunt.js — 三网精品「狩猎」辅助（原创代码，1.3.7）
 *
 * 桌面版「去程路由」面板的三件辅助都由这里出，全部是纯函数 / 纯 JS，不碰 DOM、
 * 不碰原生桥接，所以 node 测试可以直接 require 来跑（test/v137-hunt.test.js）：
 *   ① runPool：可配置并发（1–5 路）的任务池，支持取消 / 中断、结果按输入顺序返回；
 *   ② P0 狩猎测试集：46 个 IP（6 个两档重叠 + 172.64.229.0/24 末段四段均匀抽样 40 个）；
 *   ③ 实验记录表：把路由结果压成固定字段的行，再导出 CSV / Markdown。
 *
 * rule C 的判定本身在 netroute.js（主进程，能看到每跳 ASN），不在本文件。
 * 这里只负责把 netroute.js 的 ruleC 结果排进记录表。
 *
 * 用法（渲染器）：<script src="./tracehunt.js"></script> 先于 desktop.js 加载，
 * 之后 window.__yxHunt 可用；node 下 require("./tracehunt")。
 */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__yxHunt = api;
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";

  /* ================= 并发任务池 ================= */

  var CONC_DEFAULT = 4;
  var CONC_MAX = 5;
  var TOPN_DEFAULT = 10;
  var TOPN_MAX = 100;

  /** 并发数收敛到 1–5；非法值给默认 4；不超过任务数（任务少时没必要开 4 个空位） */
  function normalizeConcurrency(v, total) {
    var n = Math.round(Number(v));
    if (!isFinite(n) || n < 1) n = CONC_DEFAULT;
    if (n > CONC_MAX) n = CONC_MAX;
    var t = Math.round(Number(total));
    if (isFinite(t) && t >= 1 && n > t) n = t;
    return n;
  }

  /** Top N 收敛到 1–100（1.3.7 从 30 放宽，46 个 P0 IP 要一轮跑完） */
  function normalizeTopN(v) {
    var n = Math.round(Number(v));
    if (!isFinite(n) || n < 1) return TOPN_DEFAULT;
    if (n > TOPN_MAX) return TOPN_MAX;
    return n;
  }

  /**
   * 最多 concurrency 个 worker 并发跑 items，结果按 items 原顺序返回。
   *
   * opts:
   *   concurrency  1–5（默认 4，超过任务数按任务数）
   *   shouldStop   () => bool；每次要取下一个任务前问一次，true 就不再开新任务
   *                （已在飞的会跑完；取消不硬断子进程，避免半截 trace 让 UI 状态错乱）
   *   onStart      (item, index) => void
   *   onDone       (result, item, index) => void
   *
   * 返回 Promise<{ results, started, completed, skipped, stopped }>：
   *   results[i] 与 items[i] 对齐；未开跑的条目是 undefined。
   *   worker 抛错时该位置放 { __error: true, message }，不中断其余任务。
   */
  function runPool(items, worker, opts) {
    var list = Array.isArray(items) ? items.slice() : [];
    var o = opts || {};
    var conc = normalizeConcurrency(o.concurrency, list.length || 1);
    var results = new Array(list.length);
    var next = 0;
    var started = 0;
    var completed = 0;
    var stopped = false;

    function stopRequested() {
      return typeof o.shouldStop === "function" ? !!o.shouldStop() : false;
    }

    return new Promise(function (resolve) {
      var done = false;

      if (!list.length) {
        resolve({ results: results, started: 0, completed: 0, skipped: 0, stopped: false });
        return;
      }

      function finish() {
        if (done) return;
        if (completed < started) return;            /* 还有在飞的任务 */
        if (!stopped && started < list.length) return; /* 还有没开跑的任务 */
        done = true;
        resolve({
          results: results,
          started: started,
          completed: completed,
          skipped: list.length - started,
          stopped: stopped,
        });
      }

      function startOne(i) {
        started += 1;
        if (typeof o.onStart === "function") {
          try { o.onStart(list[i], i); } catch (e) { /* 回调出错不影响调度 */ }
        }
        Promise.resolve()
          .then(function () { return worker(list[i], i); })
          .then(function (val) { results[i] = val; }, function (err) {
            results[i] = { __error: true, message: (err && err.message) || String(err) };
          })
          .then(function () {
            completed += 1;
            if (typeof o.onDone === "function") {
              try { o.onDone(results[i], list[i], i); } catch (e) { /* ignore */ }
            }
            pump();
          });
      }

      /* 只要还能开新任务就开，直到并发占满 / 跑完 / 被取消 */
      function pump() {
        while (started - completed < conc) {
          if (stopRequested()) stopped = true;
          if (stopped) break;
          if (next >= list.length) break;
          startOne(next++);
        }
        finish();
      }

      pump();
    });
  }

  /* ================= P0 狩猎测试集 ================= */

  /* 两档源重叠的 6 个（研究员 grep 核实：5 个移动+联通、1 个电信+联通，没有三档全重叠） */
  var P0_OVERLAP = [
    "162.159.128.34",
    "162.159.128.41",
    "162.159.128.90",
    "162.159.128.113",
    "162.159.160.235",
    "104.18.46.111",
  ];

  /* meishero 电信档的 12 个 NRT（路由器实测，清单见 premium-hunt-iplists.md §4c；
     狩猎方案要求优先纳入——硬编码进预设，不靠运行时池状态） */
  var P0_PRIORITY_NRT = [
    "172.64.229.66",
    "172.64.229.82",
    "172.64.229.96",
    "172.64.229.118",
    "172.64.229.120",
    "172.64.229.144",
    "172.64.229.155",
    "172.64.229.159",
    "172.64.229.166",
    "172.64.229.180",
    "172.64.229.191",
    "172.64.229.225",
  ];

  var P0_PREFIX = "172.64.229.";
  var P0_PER_GROUP = 10; /* 末段 0–255 分 4 段，每段抽 10 个 = 40 */

  function lastOctet(ip) {
    var m = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.(\d{1,3})$/.exec(String(ip || "").trim());
    if (!m) return null;
    var n = Number(m[1]);
    return (n >= 0 && n <= 255) ? n : null;
  }

  function isPrefix24Ip(ip, prefix) {
    return typeof ip === "string" && ip.indexOf(prefix) === 0 && lastOctet(ip) != null;
  }

  /** 末段属于第几段（0:1–63 / 1:64–127 / 2:128–191 / 3:192–254） */
  function groupOfLastOctet(n) {
    if (n <= 0 || n >= 255) return -1;
    return Math.min(3, Math.floor((n - 1) / 64));
  }

  /**
   * 一个 /24 按末段四段各抽 perGroup 个，段内等间距。
   * opts.priority：优先纳入的 IP（同一 /24 内，.0/.255 会被丢掉；如 meishero 的
   *   NRT 那批）——每段先放这些，再用等间距的补满 perGroup。
   * opts.keepPriority：永不被截断的优先 IP（priority 本身超每段上限时也保留）。
   * 返回按末段升序排好的 IP 数组。
   */
  function samplePrefix24(prefix, opts) {
    var o = opts || {};
    var perGroup = Math.max(1, Math.round(Number(o.perGroup) || P0_PER_GROUP));
    var pri = Array.isArray(o.priority) ? o.priority : [];
    var keep = Array.isArray(o.keepPriority) ? o.keepPriority : [];
    var keepOctets = {};
    var groups = [[], [], [], []];

    keep.forEach(function (ip) {
      if (!isPrefix24Ip(ip, prefix)) return;
      var n = lastOctet(ip);
      if (groupOfLastOctet(n) < 0) return;
      keepOctets[n] = true;
    });
    pri = keep.concat(pri);

    pri.forEach(function (ip) {
      if (!isPrefix24Ip(ip, prefix)) return;
      var n = lastOctet(ip);
      var g = groupOfLastOctet(n);
      if (g < 0) return;
      if (groups[g].indexOf(n) < 0) groups[g].push(n);
    });

    for (var g = 0; g < 4; g++) {
      var lo = g * 64 + 1;
      var hi = g === 3 ? 254 : (g + 1) * 64;
      var span = hi - lo + 1;
      groups[g].sort(function (a, b) { return a - b; });
      /* 段内等间距候选：取每等份的中点，避开两端 */
      var picks = [];
      for (var k = 0; k < perGroup; k++) {
        picks.push(lo + Math.floor((k + 0.5) * span / perGroup));
      }
      for (var p = 0; p < picks.length && groups[g].length < perGroup; p++) {
        var v = picks[p];
        if (v >= lo && v <= hi && groups[g].indexOf(v) < 0) groups[g].push(v);
      }
      /* 等间距都撞上了（极端情况）就顺序补满 */
      for (var n = lo; n <= hi && groups[g].length < perGroup; n++) {
        if (groups[g].indexOf(n) < 0) groups[g].push(n);
      }
      groups[g].sort(function (a, b) { return a - b; });
      if (groups[g].length > perGroup) {
        /* 超上限时先保住 keepPriority 的末段，再用其余的补满 */
        var must = groups[g].filter(function (n) { return keepOctets[n]; });
        var rest = groups[g].filter(function (n) { return !keepOctets[n]; });
        groups[g] = must.concat(rest).slice(0, perGroup);
      }
    }

    var out = [];
    groups.forEach(function (arr) {
      arr.forEach(function (n) { out.push(prefix + n); });
    });
    return out;
  }

  /**
   * P0 狩猎测试集：6 个两档重叠 IP + 172.64.229.0/24 抽样 40 个 = 46。
   * meishero 的 12 个 NRT（P0_PRIORITY_NRT）永远优先纳入；opts.priority 是调用方
   * 追加的优先 IP（如池里已有的同段 IP）。
   * 返回 { ips, overlap, sampled }。
   */
  function p0Preset(opts) {
    var o = opts || {};
    var sampled = samplePrefix24(P0_PREFIX, {
      perGroup: o.perGroup,
      priority: Array.isArray(o.priority) ? o.priority : [],
      keepPriority: P0_PRIORITY_NRT,
    });
    return {
      ips: P0_OVERLAP.concat(sampled),
      overlap: P0_OVERLAP.slice(),
      sampled: sampled,
    };
  }

  /** 记录表 / 导入用的纯文本（每行一个 IP） */
  function p0PresetText(opts) {
    return p0Preset(opts).ips.join("\n") + "\n";
  }

  /* ================= 实验记录表 ================= */

  var RECORD_COLUMNS = [
    "IP/前缀",
    "线路",
    "时段",
    "跳数",
    "出境跳",
    "优质ASN(含59.43标注)",
    "置信度",
    "终点延迟ms",
    "备注",
  ];

  var CONFIDENCE_TEXT = {
    high: "high（连续≥2跳）",
    transit_single_hop: "transit_single_hop（单跳/不连续）",
    low_confidence: "low_confidence（未判定跳>40%）",
    undetermined: "undetermined",
  };

  /** 59.43.* 这类「靠前缀兜底判出来的」跳单独标注，不让它冒充实查 ASN */
  function premiumHopText(h) {
    if (!h) return "";
    var tag;
    if (typeof h.asn === "number" && h.asn > 0) tag = "AS" + h.asn;
    else if (h.ip && /^59\.43\./.test(h.ip)) tag = "59.43.*前缀";
    else if (h.ip && /^(210\.51\.|218\.105\.)/.test(h.ip)) tag = "前缀兜底";
    else tag = h.label || "优质段";
    return tag + "(" + (h.label || "?") + ")@" + h.idx;
  }

  function lastHopMs(hops) {
    var list = Array.isArray(hops) ? hops : [];
    for (var i = list.length - 1; i >= 0; i--) {
      var h = list[i];
      if (h && typeof h.ms === "number" && isFinite(h.ms)) return h.ms;
    }
    return null;
  }

  function hopCount(hops) {
    var list = Array.isArray(hops) ? hops : [];
    var max = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].idx > max) max = list[i].idx;
    }
    return max;
  }

  /**
   * 把一次去程追踪结果压成记录表的一行（字段见 RECORD_COLUMNS）。
   * meta: { line, period }（线路 / 时段，用户在面板上选）
   * 失败的追踪也出一行（跳数 0、置信度写「追踪失败」），否则这一条会在表里消失。
   */
  function recordRow(ip, result, meta) {
    var m = meta || {};
    var r = result || {};
    var row = {
      ip: ip || r.target || "",
      line: m.line || "",
      period: m.period || "",
      hops: 0,
      exitHop: "—",
      premium: "无",
      confidence: "",
      lastMs: "",
      note: "",
      hit: false,
    };
    if (!r.ok) {
      row.confidence = "追踪失败";
      row.note = "失败：" + (r.error || "未知");
      return row;
    }
    var ruleC = r.ruleC || null;
    row.hops = hopCount(r.hops);
    if (ruleC) {
      row.hit = !!ruleC.hit;
      row.exitHop = ruleC.exitHop == null ? "—" : String(ruleC.exitHop);
      row.confidence = CONFIDENCE_TEXT[ruleC.confidence] || String(ruleC.confidence || "");
      if (ruleC.premiumHops && ruleC.premiumHops.length) {
        row.premium = ruleC.premiumHops.map(premiumHopText).join("、");
      }
    } else {
      row.confidence = "undetermined";
    }
    var ms = lastHopMs(r.hops);
    row.lastMs = ms == null ? "" : String(Math.round(ms * 10) / 10);
    var notes = [];
    if (r.degraded) notes.push(String(r.degraded));
    if (r.lookupSkipped > 0) notes.push(r.lookupSkipped + " 跳超出查询预算未判 ASN");
    if (ruleC && ruleC.unknownHops > 0) notes.push("未判定 " + ruleC.unknownHops + "/" + ruleC.publicHops);
    /* 没命中但有前端精品标签（老字段 premium）时提示一句，避免看表的人以为漏了 */
    if (ruleC && !ruleC.hit && Array.isArray(r.premium) && r.premium.length) {
      notes.push("路径有优质段但不在出境跳后");
    }
    row.note = notes.join("；");
    return row;
  }

  /** entries: [{ip, result}]（按展示顺序）；返回行数组 */
  function buildRecordRows(entries, meta) {
    var list = Array.isArray(entries) ? entries : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i] || {};
      out.push(recordRow(e.ip, e.result, meta));
    }
    return out;
  }

  function rowValues(row) {
    return [
      row.ip,
      row.line,
      row.period,
      String(row.hops),
      row.exitHop,
      row.premium,
      row.confidence,
      row.lastMs,
      row.note,
    ];
  }

  function csvCell(v) {
    var s = v == null ? "" : String(v);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /** CSV：带 UTF-8 BOM（Excel 直接双击不乱码），CRLF 换行 */
  function rowsToCsv(rows) {
    var list = Array.isArray(rows) ? rows : [];
    var lines = [RECORD_COLUMNS.map(csvCell).join(",")];
    list.forEach(function (row) {
      lines.push(rowValues(row).map(csvCell).join(","));
    });
    return "\ufeff" + lines.join("\r\n") + "\r\n";
  }

  /** Markdown 表格（管道符转义，换行压成空格） */
  function rowsToMarkdown(rows) {
    var list = Array.isArray(rows) ? rows : [];
    function md(v) {
      return String(v == null ? "" : v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    }
    var out = [];
    out.push("| " + RECORD_COLUMNS.map(md).join(" | ") + " |");
    out.push("|" + RECORD_COLUMNS.map(function () { return " --- "; }).join("|") + "|");
    list.forEach(function (row) {
      out.push("| " + rowValues(row).map(md).join(" | ") + " |");
    });
    return out.join("\n") + "\n";
  }

  /** 记录表文件名：带线路 / 时段 / 日期，方便两份时段分开存 */
  function recordFileName(meta, now) {
    var m = meta || {};
    var d = now instanceof Date ? now : new Date();
    function pad(n) { return (n < 10 ? "0" : "") + n; }
    var stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes());
    var parts = ["youxuan-狩猎记录"];
    if (m.line) parts.push(m.line);
    if (m.period) parts.push(m.period);
    parts.push(stamp);
    return parts.join("-").replace(/[\\/:*?"<>|\s]+/g, "") + ".csv";
  }

  /** 记录表里「命中」的条数（只用于面板上的一句话统计） */
  function summarizeRows(rows) {
    var list = Array.isArray(rows) ? rows : [];
    var hit = 0, high = 0, failed = 0;
    list.forEach(function (r) {
      if (!r) return;
      if (r.hit) hit += 1;
      if (String(r.confidence).indexOf("high") === 0) high += 1;
      if (r.confidence === "追踪失败") failed += 1;
    });
    return { total: list.length, hit: hit, high: high, failed: failed };
  }

  return {
    CONC_DEFAULT: CONC_DEFAULT,
    CONC_MAX: CONC_MAX,
    TOPN_DEFAULT: TOPN_DEFAULT,
    TOPN_MAX: TOPN_MAX,
    normalizeConcurrency: normalizeConcurrency,
    normalizeTopN: normalizeTopN,
    runPool: runPool,
    P0_OVERLAP: P0_OVERLAP.slice(),
    P0_PRIORITY_NRT: P0_PRIORITY_NRT.slice(),
    P0_PREFIX: P0_PREFIX,
    P0_PER_GROUP: P0_PER_GROUP,
    samplePrefix24: samplePrefix24,
    p0Preset: p0Preset,
    p0PresetText: p0PresetText,
    RECORD_COLUMNS: RECORD_COLUMNS.slice(),
    recordRow: recordRow,
    buildRecordRows: buildRecordRows,
    rowsToCsv: rowsToCsv,
    rowsToMarkdown: rowsToMarkdown,
    recordFileName: recordFileName,
    summarizeRows: summarizeRows,
    premiumHopText: premiumHopText,
  };
});
