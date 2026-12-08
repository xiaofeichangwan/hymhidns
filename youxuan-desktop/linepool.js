/**
 * linepool.js — 按线路建池的优质 IP 榜（1.3.17，P2-7，联通先行）
 *
 * 数据来自 2026-12-08 的狩猎五轮实测（230 行，桌面 1.3.7 记录）：
 *   • 联通：162.159.160.235 四轮实测确认，均值优势约 +31%（+31.0 / +29.4 / +32.5 / +30.6）；
 *     172.64.229.36 / .10 / .61 / .214 已出局；
 *   • 电信：172.64.229.87 单轮 65ms、+21.7%，标「待第二轮确认」；
 *     162.159.160.235 的电信数据 −159%，不进电信榜；
 *   • 移动：数据被污染，不进池，只保留原始记录，榜标「待补」。
 *
 * 每条记录都带实测轮次与优势值，联通榜 / 电信榜 / 移动榜分开展示；
 * 同一个 IP 在不同线路可以属于不同榜（例如 .235 只在联通榜）。
 *
 * 纯数据 + 纯函数 / UMD：node 测试 require，渲染器 <script> 加载后 window.__yxLinePool。
 */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__yxLinePool = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var DATA_SOURCE = "狩猎五轮（230 行，桌面 1.3.7，2026-12-08）";

  var LINES = [
    {
      key: "unicom",
      carrier: "AS9929",
      label: "联通",
      status: "confirmed",
      statusText: "已确认",
      note: "4 轮实测确认；同段出局 IP 不再进榜。",
      items: [
        {
          ip: "162.159.160.235",
          rounds: 4,
          advantage: 31.0,
          samples: [31.0, 29.4, 32.5, 30.6],
          note: "四轮稳定为正，联通榜首选"
        }
      ],
      excluded: [
        { ip: "172.64.229.36", reason: "四轮实测出局" },
        { ip: "172.64.229.10", reason: "四轮实测出局" },
        { ip: "172.64.229.61", reason: "四轮实测出局" },
        { ip: "172.64.229.214", reason: "四轮实测出局" }
      ]
    },
    {
      key: "telecom",
      carrier: "AS4809",
      label: "电信",
      status: "pending_confirmation",
      statusText: "待第二轮确认",
      note: "只有 1 轮数据，先单列观察；.235 的电信数据为 −159%，不列入。",
      items: [
        {
          ip: "172.64.229.87",
          rounds: 1,
          advantage: 21.7,
          avgMs: 65,
          samples: [21.7],
          note: "单轮 65ms / +21.7%，等第二轮确认"
        }
      ],
      excluded: [
        { ip: "162.159.160.235", reason: "电信实测 −159%，只在联通榜" }
      ]
    },
    {
      key: "mobile",
      carrier: "AS58807",
      label: "移动",
      status: "pending",
      statusText: "待补",
      note: "移动数据被污染，不进池；原始记录保留，等下一轮干净数据。",
      items: [],
      excluded: []
    }
  ];

  var NOTES = [
    "优质 ASN 五轮全部为 0：该列统计的是「出境跳之后有没有 premium 跳」，不是端点 IP 的 ASN，所以为 0 不代表 IP 差。",
    "优势值 = 相对同轮普通候选的延迟优势（正数更好），每条都带实测轮次；单轮数据只作参考。"
  ];

  function lines() {
    return LINES.map(function (l) {
      return {
        key: l.key, carrier: l.carrier, label: l.label, status: l.status,
        statusText: l.statusText, note: l.note,
        items: l.items.map(function (it) { return Object.assign({}, it); }),
        excluded: l.excluded.map(function (e) { return Object.assign({}, e); })
      };
    });
  }

  function lineByKey(key) {
    var hit = null;
    LINES.forEach(function (l) { if (l.key === key) hit = l; });
    return hit;
  }

  /** 某个 IP 在哪条线路榜上（可能多条；同 IP 不同线路结果可以不同）。 */
  function tagsForIp(ip) {
    var out = [];
    LINES.forEach(function (l) {
      l.items.forEach(function (it) {
        if (it.ip === ip) {
          out.push({
            key: l.key, label: l.label, status: l.status, statusText: l.statusText,
            rounds: it.rounds, advantage: it.advantage, note: it.note
          });
        }
      });
    });
    return out;
  }

  function tagText(tag) {
    if (!tag) return "";
    return tag.label + "榜 " + (tag.advantage >= 0 ? "+" : "") + Number(tag.advantage).toFixed(1) + "%（实测 " + tag.rounds + " 轮）";
  }

  function advantageText(v) {
    var n = Number(v);
    if (!isFinite(n)) return "—";
    return (n >= 0 ? "+" : "") + n.toFixed(1) + "%";
  }

  /** 给渲染用的行（按优势从高到低；单轮也排在里面，但状态会写明） */
  function rowsFor(key) {
    var l = lineByKey(key);
    if (!l) return [];
    return l.items.slice().sort(function (a, b) { return b.advantage - a.advantage; }).map(function (it) {
      return Object.assign({}, it, {
        line: l.key, lineLabel: l.label, status: l.status, statusText: l.statusText,
        advantageText: advantageText(it.advantage),
        roundsText: "实测 " + it.rounds + " 轮"
      });
    });
  }

  function summaryText() {
    var parts = LINES.map(function (l) {
      return l.label + " " + l.items.length + " 个" + (l.status === "confirmed" ? "" : "（" + l.statusText + "）");
    });
    return "按线榜：" + parts.join(" · ");
  }

  return {
    DATA_SOURCE: DATA_SOURCE,
    LINES: LINES,
    NOTES: NOTES,
    lines: lines,
    lineByKey: lineByKey,
    tagsForIp: tagsForIp,
    tagText: tagText,
    advantageText: advantageText,
    rowsFor: rowsFor,
    summaryText: summaryText
  };
});
