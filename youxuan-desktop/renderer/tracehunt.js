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

  /* ================= 一轮「验路由」的收尾（1.3.9：抽出来能测） ================= */

  /**
   * 把 runPool 的 job 结果对齐回面板的 routeResults，并指出哪些条目要补记一条
   * 「追踪失败」样本。desktop.js 的 traceList 收尾调它（纯函数，node 直接测）。
   *
   * 规则（与 1.3.8 面板行为逐条一致，1.3.8 终审 9.4 / P3 两项都在这里）：
   *   - 点了停止时，本轮没开跑的条目（results[i] === undefined）与开跑即被取消
   *     短路的条目（{cancelled:true}）一律标 { ok:false, error:"cancelled", cancelled:true }，
   *     **不留上一轮的旧值**，也不记样本；
   *   - 已经验完的条目（记录里有值且不是 loading）原样保留；
   *   - worker 同步抛错时 runPool 只在 results[i] 放 { __error, message }，
   *     这里标 { ok:false, error:"trace-exception:…" } 并回一条 sample，
   *     绝不能标成用户停的「未验（已停止）」；
   *   - 其余还停在 loading 的条目按「取消」处理（正常跑完不会出现）。
   *
   * 返回 { results: { ip: value }, samples: [{ ip, result }] }。
   */
  function finishRouteRun(ips, prevResults, jobRes, opts) {
    var list = Array.isArray(ips) ? ips : [];
    var prev = prevResults || {};
    var res = jobRes || {};
    var cancelled = !!(opts && opts.cancelled);
    var rawList = Array.isArray(res.results) ? res.results : [];
    var out = {};
    var samples = [];
    list.forEach(function (ip, i) {
      var cur = prev[ip];
      var raw = rawList[i];
      if (cancelled) {
        var started;
        if (raw !== undefined) started = !raw.cancelled;
        else if (typeof res.completed === "number") started = i < res.completed;
        else started = true;
        if (!started) {
          out[ip] = { ok: false, error: "cancelled", cancelled: true };
          return;
        }
      }
      /* 1.3.10（1.3.9 终审 P3 D2）：本轮 worker 抛错的判定必须在「已验完的值原样
         保留」之前。上一轮验完的 IP 这轮重新验时若抛错，面板应显示这轮的「追踪
         失败」，而不是拿旧的成功结果把这次异常盖掉、连样本都不记。 */
      if (raw && raw.__error) {
        var failed = { ok: false, error: "trace-exception:" + (raw.message || "unknown") };
        out[ip] = failed;
        samples.push({ ip: ip, result: failed });
        return;
      }
      if (cur && !cur.loading) { out[ip] = cur; return; }
      /* 1.3.10（P3 D3）：条目还停在 loading（routeRequest 的结果没来得及写进
         routeResults，例如旧包 / 并发路径差异），但 jobRes 里已经是正常结果时
         直接采用它，不能落到最后的「取消」分支把一次真实测量吞掉。 */
      if (raw !== undefined && raw !== null && !raw.cancelled && !raw.loading) { out[ip] = raw; return; }
      out[ip] = { ok: false, error: "cancelled", cancelled: true };
    });
    return { results: out, samples: samples };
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

  /* ================= 实验记录表 =================
     1.3.8：对齐《三网精品狩猎方案》§3.4 的 11 列（抖动 / 命中次数两列由历史样本聚合）。
     1.3.9（1.3.8 终审日志 P1/P2）：两列的聚合口径改成
       - 抖动 ms：按 (IP, 线路, 时段) 三元组分组、只取该组**最近 10 次**有效成功样本的
         **样本标准差**（分母 n−1；见 sampleStdDev 注释），跨时段绝不混算；
         窗口内样本数 < 2 显示「—」。
       - 命中次数：同一 (ip, line) 下 hit === true 的累计次数（跨时段也算），并带
         结构化明细 { total, by_slot, last_hit_slot }，备注里写出分时段命中分布。
     单次测量本身的每一行都保留，不因为聚合而合并/覆盖。 */

  var RECORD_COLUMNS = [
    "IP/前缀",
    "线路",
    "时段",
    "跳数",
    "出境跳",
    "优质ASN(含59.43标注)",
    "置信度",
    "终点延迟ms",
    "抖动",
    "命中次数",
    "备注",
    "分时段命中",
  ];

  /* 持久化上限：desktop-settings.json 里最多留这么多条测量明细（最旧的先丢）。
     一条约 200 字节，1000 条约 200KB，够跨几个时段复测，又不会把设置文件撑爆。 */
  var HUNT_SAMPLE_MAX = 1000;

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

  /**
   * 目标 IP 是否真的到达：路由里必须存在 h.ip === targetIp 且有有效 RTT 的跳。
   *
   * 1.3.10（止血：手机流量 ICMP 被过滤导致线上数据污染）：以前 lastHopMs 从最后
   * 一跳往前取第一个有数字的跳，目标不回应时会把热点网关（192.168.43.1，2ms）或
   * 中途跳（约 35ms）当成「终点延迟」，污染抖动与优势计算。现在只认目标 IP 本身：
   * 没到目标就返回 null，绝不拿网关 / 中途跳顶替。
   * targetIp 是域名时无法与跳里的 IP 直接比对，也返回 null（宁可不给值，也不猜）。
   */
  function targetHop(hops, targetIp) {
    var list = Array.isArray(hops) ? hops : [];
    var t = typeof targetIp === "string" ? targetIp.trim() : "";
    if (!t) return null;
    for (var i = 0; i < list.length; i++) {
      var h = list[i];
      if (!h || typeof h.ip !== "string" || h.ip !== t) continue;
      if (typeof h.ms === "number" && isFinite(h.ms)) return h;
    }
    return null;
  }

  /** 终点延迟：只有目标 IP 自己回应了才有值；否则 null（调用方显示「—」） */
  function lastHopMs(hops, targetIp) {
    var h = targetHop(hops, targetIp);
    return h ? h.ms : null;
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
      lastMs: "—",
      jitter: "—",
      hitCount: 0,
      note: "",
      hit: false,
      reachedTarget: false,
      hitSummary: emptyHitSummary(),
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
      row.hitCount = row.hit ? 1 : 0; /* 单次测量：命中就是 1；有历史样本时再由 applyAggregates 覆盖 */
      row.exitHop = ruleC.exitHop == null ? "—" : String(ruleC.exitHop);
      row.confidence = CONFIDENCE_TEXT[ruleC.confidence] || String(ruleC.confidence || "");
      if (ruleC.premiumHops && ruleC.premiumHops.length) {
        row.premium = ruleC.premiumHops.map(premiumHopText).join("、");
      }
    } else {
      row.confidence = "undetermined";
    }
    /* 1.3.10：终点延迟只认 targetIp 自己那一跳；没到目标就「—」并在备注里说明，
       绝不把网关 / 中途跳的 RTT 当成终点延迟（那会污染抖动与优势计算）。 */
    var targetIp = (typeof r.target === "string" && r.target) ? r.target : (ip || "");
    var ms = lastHopMs(r.hops, targetIp);
    row.reachedTarget = ms != null;
    row.lastMs = ms == null ? "—" : String(Math.round(ms * 10) / 10);
    var notes = [];
    if (ms == null) {
      notes.push("未达终点（路由里没有目标 IP 的应答，终点延迟按「—」计，不把网关/中途跳当终点）");
    }
    if (r.degraded) notes.push(String(r.degraded));
    if (r.lookupSkipped > 0) notes.push(r.lookupSkipped + " 跳超出查询预算未判 ASN");
    if (ruleC && ruleC.unknownHops > 0) notes.push("未判定 " + ruleC.unknownHops + "/" + ruleC.publicHops);
    /* 没命中但有前端精品标签（老字段 premium）时提示一句，避免看表的人以为漏了 */
    if (ruleC && !ruleC.hit && Array.isArray(r.premium) && r.premium.length) {
      notes.push("路径有优质段（CUG 等）但未计入三网命中");
    }
    row.note = notes.join("；");
    return row;
  }

  /** entries: [{ip, result}]（按展示顺序）；返回行数组。
   *  opts.samples：已记录的全部测量样本（见 sampleFromResult / appendSample）；
   *  传入时就按 (ip, line) 把「抖动」「命中次数」填好。不传则两列是默认值。 */
  function buildRecordRows(entries, meta, opts) {
    var list = Array.isArray(entries) ? entries : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i] || {};
      out.push(recordRow(e.ip, e.result, meta));
    }
    if (opts && Array.isArray(opts.samples)) return applyAggregates(out, opts.samples);
    return out;
  }

  /* ================= 抖动 / 命中次数（1.3.9：三元组 + 滚动窗口 + by_slot） =================

     1.3.8 的抖动按 (ip, line) 把不同时段的终点延迟混在一起算，而晚高峰与深夜的基线
     通常差 50–100ms，混算出来的值会把正常 IP 判成「不稳定」（评审实算：晚高峰
     [290,300,310] 与深夜 [190,200,210] 各自 sd=10，六数混算 sd≈55.5，差 5.5 倍；
     n=2 时跨时段 [300,200] 混算 70.7，同时段 [300,310] 只有 7.07）。1.3.9 起：
       - 抖动只按 (IP, 线路, 时段) 三元组分组，跨时段绝不混算；
       - 每组只取最近 HUNT_JITTER_WINDOW(=10) 次有效成功样本（lastMs 是数字的样本，
         按追加/时间顺序取最后 10 条），更早的样本退出窗口；
       - 窗口内样本数 < 2 → 抖动无定义，显示「—」。
     命中次数仍按 (ip, line) 跨时段累计，但补上结构化明细：
       - total           命中总次数（只数 hit === true 的样本，不是测量次数）；
       - by_slot         分时段命中次数映射，如 { "晚高峰": 2, "深夜": 1 }；
       - last_hit_slot   最近一次命中的时段名（一次都没命中过是 ""）。
     这样「同一时段 2 命中 + 另一时段 1 未命中」与「跨 2 个时段各 1 命中」不会再
     输出同一句备注（1.3.8 评审的碰撞对子 A / B）。
  */

  /** 抖动聚合同键：(IP, 线路, 时段) 三元组——不带时段会把不同基线混算 */
  function huntKey(ip, line, period) {
    return String(ip || "") + "\u0000" + String(line || "") + "\u0000" + String(period || "");
  }

  /** 命中汇总键：(IP, 线路)——命中次数本来就是跨时段累计的 */
  function huntLineKey(ip, line) {
    return String(ip || "") + "\u0000" + String(line || "");
  }

  /** 抖动滚动窗口：每组只取最近这么多次有效成功样本 */
  var HUNT_JITTER_WINDOW = 10;

  /**
   * 样本标准差（分母 n−1）——这是「抖动」的公式，写死在这里并保持测试一致：
   *   mean = Σx / n；sd = sqrt( Σ(x−mean)² / (n−1) )。
   * 为什么不用总体标准差（n）：这些测量是对这条线路的抽样，不是全部测量总体；
   * n<2 时样本标准差无定义，所以返回 null（表里显示「—」）。
   * 舍入到 0.1ms（终点延迟本身也只记 0.1ms）。
   */
  function sampleStdDev(values) {
    var xs = (Array.isArray(values) ? values : []).filter(function (v) {
      return typeof v === "number" && isFinite(v);
    });
    if (xs.length < 2) return null;
    var sum = 0;
    for (var i = 0; i < xs.length; i++) sum += xs[i];
    var mean = sum / xs.length;
    var sq = 0;
    for (var j = 0; j < xs.length; j++) sq += (xs[j] - mean) * (xs[j] - mean);
    return Math.sqrt(sq / (xs.length - 1));
  }

  /** 抖动列的显示文本：样本 < 2 →「—」，否则固定 1 位小数（如 12.4 / 0.0） */
  function jitterText(values) {
    var sd = sampleStdDev(values);
    if (sd == null) return "—";
    return sd.toFixed(1);
  }

  /** 滚动窗口：只留最后 HUNT_JITTER_WINDOW 个值（调用方给的是追加/时间顺序） */
  function jitterWindow(values) {
    var xs = Array.isArray(values) ? values : [];
    return xs.length > HUNT_JITTER_WINDOW ? xs.slice(xs.length - HUNT_JITTER_WINDOW) : xs.slice();
  }

  /* ---------- 命中汇总：{ total, by_slot, last_hit_slot } ---------- */

  function emptyHitSummary() {
    return { total: 0, by_slot: {}, last_hit_slot: "" };
  }

  /** 复制一份命中汇总，调用方改不到聚合内部状态 */
  function cloneHitSummary(s) {
    var src = s || emptyHitSummary();
    var by = {};
    Object.keys(src.by_slot || {}).forEach(function (k) { by[k] = src.by_slot[k]; });
    return {
      total: Number(src.total) || 0,
      by_slot: by,
      last_hit_slot: src.last_hit_slot || "",
    };
  }

  /**
   * 跨时段命中：至少 2 个时段各自有命中，且命中总数 ≥ 2。
   * 时段为空串（没选时段的老样本）不算一个时段，免得把同一次计时错算成两个时段。
   */
  function isCrossSlotHit(s) {
    if (!s) return false;
    var slots = Object.keys(s.by_slot || {}).filter(function (k) { return k !== ""; });
    return slots.length >= 2 && (Number(s.total) || 0) >= 2;
  }

  /** 分时段命中的文字（按首次命中的先后）：「晚高峰 2、深夜 1」 */
  function hitSlotText(by_slot) {
    var o = (by_slot && typeof by_slot === "object") ? by_slot : {};
    var parts = [];
    Object.keys(o).forEach(function (k) {
      parts.push((k || "未标时段") + " " + o[k]);
    });
    return parts.join("、");
  }

  /** 命中汇总的一句话（面板 / 备注 / Markdown 共用，保证 A、B 两种情形文字不同） */
  function hitSummaryText(s) {
    var sum = s || emptyHitSummary();
    if (!(Number(sum.total) || 0)) return "";
    return "分时段：" + hitSlotText(sum.by_slot) + (isCrossSlotHit(sum) ? "；跨时段命中" : "");
  }

  /**
   * 把一次追踪结果压成一条「测量明细样本」（持久化用）。字段都可 JSON 序列化。
   * meta: { line, period, session }；at 不传就用当前时间。
   */
  function sampleFromResult(ip, result, meta, at) {
    var m = meta || {};
    var row = recordRow(ip, result, m);
    var ms = (row.lastMs === "" || row.lastMs === "—") ? null : Number(row.lastMs);
    if (ms != null && !isFinite(ms)) ms = null;
    var stamp;
    if (at instanceof Date) stamp = at.toISOString();
    else if (typeof at === "string" && at) stamp = at;
    else stamp = new Date().toISOString();
    return {
      ip: row.ip,
      line: row.line,
      period: row.period,
      at: stamp,
      session: (m.session == null ? 0 : m.session),
      hit: !!row.hit,
      lastMs: ms,
      confidence: row.confidence,
      hops: row.hops,
      exitHop: row.exitHop,
      premium: row.premium,
      note: row.note,
    };
  }

  /**
   * 追加一条样本（纯函数，返回新数组）：超出 max 条就丢最旧的。
   * 非法样本（缺 ip）直接忽略。
   */
  function appendSample(samples, sample, max) {
    var list = Array.isArray(samples) ? samples.slice() : [];
    if (!sample || typeof sample !== "object" || !sample.ip) return list;
    list.push(sample);
    var cap = Math.max(1, Math.round(Number(max) || HUNT_SAMPLE_MAX));
    if (list.length > cap) list = list.slice(list.length - cap);
    return list;
  }

  /** 读回持久化样本时的清洗：坏条目丢掉，字段补成可聚合的形态 */
  function normalizeSamples(samples) {
    var list = Array.isArray(samples) ? samples : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (!s || typeof s !== "object" || typeof s.ip !== "string" || !s.ip) continue;
      var ms = (typeof s.lastMs === "number" && isFinite(s.lastMs)) ? s.lastMs : null;
      out.push({
        ip: s.ip,
        line: typeof s.line === "string" ? s.line : "",
        period: typeof s.period === "string" ? s.period : "",
        at: typeof s.at === "string" ? s.at : "",
        session: (typeof s.session === "number" && isFinite(s.session)) ? s.session : 0,
        hit: !!s.hit,
        lastMs: ms,
        confidence: typeof s.confidence === "string" ? s.confidence : "",
        hops: (typeof s.hops === "number" && isFinite(s.hops)) ? s.hops : 0,
        exitHop: typeof s.exitHop === "string" ? s.exitHop : "—",
        premium: typeof s.premium === "string" ? s.premium : "无",
        note: typeof s.note === "string" ? s.note : "",
      });
    }
    return out;
  }

  /**
   * 聚合：
   *   triples[(ip, line, period)] = { ip, line, period, latencies:[最近 10 次有效延迟],
   *                                   sampleCount, rounds, hits, jitter }
   *   lines[(ip, line)]            = { ip, line, rounds, periods, total, by_slot,
   *                                   last_hit_slot, hitSummary, crossSlotHit, hitPeriodCount }
   * 只有成功追踪且终点延迟有效（lastMs 是数字）的样本进 latencies；失败的追踪
   * 不参与抖动，但计入 rounds（它确实测过一次）。抖动窗口只保留最近 10 个有效样本。
   */
  function aggregateSamples(samples) {
    var triples = {};
    var lines = {};
    var order = [];
    var list = Array.isArray(samples) ? samples : [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (!s || typeof s !== "object" || !s.ip) continue;
      var line = typeof s.line === "string" ? s.line : "";
      var period = typeof s.period === "string" ? s.period : "";

      /* 命中汇总：(ip, line)，跨时段累计；by_slot 是分时段命中次数 */
      var lk = huntLineKey(s.ip, line);
      var lin = lines[lk];
      if (!lin) {
        lin = lines[lk] = {
          ip: s.ip, line: line, rounds: 0, periods: [],
          total: 0, by_slot: {}, last_hit_slot: "",
        };
      }
      lin.rounds += 1;
      if (period && lin.periods.indexOf(period) < 0) lin.periods.push(period);
      if (s.hit) {
        lin.total += 1;
        lin.by_slot[period] = (lin.by_slot[period] || 0) + 1;
        lin.last_hit_slot = period;
      }

      /* 抖动：(ip, line, period) 三元组，只留最近 10 次有效样本 */
      var tk = huntKey(s.ip, line, period);
      var t = triples[tk];
      if (!t) {
        t = triples[tk] = {
          ip: s.ip, line: line, period: period,
          latencies: [], rounds: 0, hits: 0,
        };
        order.push(tk);
      }
      t.rounds += 1;
      if (s.hit) t.hits += 1;
      if (typeof s.lastMs === "number" && isFinite(s.lastMs)) {
        t.latencies.push(s.lastMs);
        if (t.latencies.length > HUNT_JITTER_WINDOW) t.latencies.shift();
      }
    }
    order.forEach(function (tk) {
      var t = triples[tk];
      t.sampleCount = t.latencies.length;
      t.jitter = jitterText(t.latencies);
    });
    Object.keys(lines).forEach(function (lk) {
      var lin = lines[lk];
      lin.crossSlotHit = isCrossSlotHit(lin);
      lin.hitPeriodCount = Object.keys(lin.by_slot).filter(function (k) { return k !== ""; }).length;
      lin.hitSummary = cloneHitSummary(lin);
    });
    return {
      keys: order,
      triples: triples,
      lines: lines,
      /** 按 (ip, line) 取命中汇总 { total, by_slot, last_hit_slot } */
      hitSummary: function (ip, line) {
        var lin = lines[huntLineKey(ip, line)];
        return lin ? cloneHitSummary(lin) : emptyHitSummary();
      },
    };
  }

  /** 把聚合结果填进行里（抖动 / 命中次数 / hitSummary；多轮时在备注末尾补累计句）
   *  抖动取该行 (IP, 线路, 时段) 三元组的滚动窗口值；命中汇总取 (IP, 线路)。 */
  function applyAggregates(rows, samples) {
    var list = Array.isArray(rows) ? rows : [];
    var agg = aggregateSamples(samples);
    list.forEach(function (row) {
      if (!row) return;
      var t = agg.triples[huntKey(row.ip, row.line, row.period)];
      if (t) {
        row.jitter = t.jitter;
        row.jitterSamples = t.sampleCount;
      }
      var lin = agg.lines[huntLineKey(row.ip, row.line)];
      if (!lin) return;
      row.hitCount = lin.total;
      row.rounds = lin.rounds;
      row.periodCount = lin.periods.length;
      row.hitSummary = cloneHitSummary(lin);
      row.crossSlotHit = lin.crossSlotHit;
      row.hitPeriodCount = lin.hitPeriodCount;
      if (lin.rounds > 1) {
        var extra = "累计 " + lin.rounds + " 次测量"
          + (lin.periods.length > 1 ? "（" + lin.periods.length + " 个时段）" : "")
          + "，命中 " + lin.total + " 次"
          + (lin.total ? "（" + hitSummaryText(lin) + "）" : "");
        row.note = row.note ? (row.note + "；" + extra) : extra;
      }
    });
    return list;
  }

  /** 把持久化样本还原成 11 列的行（按记录时间升序），并带上聚合值 */
  function rowsFromSamples(samples) {
    var list = normalizeSamples(samples);
    var rows = list.map(function (s) {
      return {
        ip: s.ip,
        line: s.line,
        period: s.period,
        hops: s.hops,
        exitHop: s.exitHop,
        premium: s.premium || "无",
        confidence: s.confidence,
        lastMs: s.lastMs == null ? "—" : String(s.lastMs),
        jitter: "—",
        hitCount: 0,
        note: s.note,
        hit: !!s.hit,
        at: s.at,
      };
    });
    return applyAggregates(rows, list);
  }

  /**
   * 第 12 列「分时段命中」：直接给 by_slot 的紧凑 JSON（键按首次命中顺序，无空格）。
   * 例：{"晚高峰":2,"深夜":1}；没有命中过是 {}。
   * 这样导出 CSV 后不用解析中文备注，直接 JSON.parse 就能算各时段命中数与 crossSlotHit
   * （≥2 个非空时段各有命中且 total ≥ 2）。
   */
  function bySlotCell(row) {
    var by = (row && row.hitSummary && row.hitSummary.by_slot) ? row.hitSummary.by_slot : {};
    var keys = Object.keys(by);
    if (!keys.length) return "{}";
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      parts.push(JSON.stringify(String(keys[i])) + ":" + (Number(by[keys[i]]) || 0));
    }
    return "{" + parts.join(",") + "}";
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
      row.jitter || "—",
      String(typeof row.hitCount === "number" ? row.hitCount : 0),
      row.note,
      bySlotCell(row),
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
    bySlotCell: bySlotCell,
    lastHopMs: lastHopMs,
    targetHop: targetHop,
    HUNT_SAMPLE_MAX: HUNT_SAMPLE_MAX,
    recordRow: recordRow,
    buildRecordRows: buildRecordRows,
    rowsToCsv: rowsToCsv,
    rowsToMarkdown: rowsToMarkdown,
    recordFileName: recordFileName,
    summarizeRows: summarizeRows,
    premiumHopText: premiumHopText,
    huntKey: huntKey,
    huntLineKey: huntLineKey,
    HUNT_JITTER_WINDOW: HUNT_JITTER_WINDOW,
    sampleStdDev: sampleStdDev,
    jitterText: jitterText,
    jitterWindow: jitterWindow,
    emptyHitSummary: emptyHitSummary,
    cloneHitSummary: cloneHitSummary,
    isCrossSlotHit: isCrossSlotHit,
    hitSlotText: hitSlotText,
    hitSummaryText: hitSummaryText,
    finishRouteRun: finishRouteRun,
    sampleFromResult: sampleFromResult,
    appendSample: appendSample,
    normalizeSamples: normalizeSamples,
    aggregateSamples: aggregateSamples,
    applyAggregates: applyAggregates,
    rowsFromSamples: rowsFromSamples,
  };
});
