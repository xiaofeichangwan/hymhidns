/**
 * registry.js — 来源注册表（1.3.18，借 sinspired/CloudflareBestIP 的结构，只借想法）
 *
 * 五分类落表：官方段 / AS209242 / 已知上游 / 待验 / 隔离。每条都带来源时间戳。
 *
 * 为什么单独一个模块：
 *   - 条目级来源溯源（结果行标来源 + 日期）与上游准入门要共用同一张表；
 *   - 验纯必须脚本化可复核：官方段 / AS209242 范围校验，输出逐条通过 / 失败清单，
 *     不写「验纯完成」这种没有证据的表述；
 *   - 隔离池（待 Lei 实线测）与正式池永不混池：准入函数只看分类与实测状态，
 *     不看来源名气。
 *
 * 数据本身在 config/source-registry.json（静态快照，改数据不改代码）；
 * ci/purity-check.mjs 是这张表的命令行验纯入口。
 */
"use strict";

const CATEGORIES = [
  { key: "official", label: "官方段", note: "Cloudflare 官方 ips-v4 / ips-v6" },
  { key: "as209242", label: "AS209242", note: "Spectrum 段（188.164.248.0/24），与官方段并列的真 CF 依据" },
  { key: "known", label: "已知上游", note: "已接入 QUALITY_SOURCES 的公开源" },
  { key: "pending", label: "待验", note: "候选源：还没过闸，不入池" },
  { key: "isolated", label: "隔离", note: "隔离观察池：等 Lei 实线测，永不与正式池混池" },
];

/* 条目状态（1.3.18 终审修复：隔离池去重与验纯失败的处置状态）
 *   pending-line-test  待 Lei 实线测（唯一会进实线测批次的隔离状态）
 *   in-formal-pool     已在正式池（对正式池全量去重命中，不再进待测清单，也不再让 Lei 重测）
 *   blocked            封禁（验纯失败等），既不入池也不回待测清单；上游同步不得把它拉回 pending
 *   measured-pass      实线测通过（唯一可进正式池的状态）
 *   measured-fail      实线测未通过（留在隔离池观察，可复测） */
const STATUS_PENDING = "pending-line-test";
const STATUS_IN_FORMAL_POOL = "in-formal-pool";
const STATUS_BLOCKED = "blocked";
const STATUS_MEASURED_PASS = "measured-pass";
const STATUS_MEASURED_FAIL = "measured-fail";

const FORMAL_STATUSES = [STATUS_MEASURED_PASS];
const TESTABLE_STATUSES = [STATUS_PENDING, STATUS_MEASURED_FAIL, STATUS_MEASURED_PASS];
const IN_FORMAL_POOL_STATUSES = [STATUS_IN_FORMAL_POOL];
const BLOCKED_STATUSES = [STATUS_BLOCKED];
const ISOLATED_STATUSES = [STATUS_PENDING, STATUS_MEASURED_FAIL, STATUS_MEASURED_PASS, STATUS_IN_FORMAL_POOL, STATUS_BLOCKED];
/* 上游同步不可降级的状态：已有结论的条目，后续同步一律保持，不得拉回 pending */
const STICKY_STATUSES = [STATUS_BLOCKED, STATUS_IN_FORMAL_POOL, STATUS_MEASURED_PASS, STATUS_MEASURED_FAIL];

function isIPv4(s) {
  if (typeof s !== "string") return false;
  const parts = s.split(".");
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

/* IPv6：同一条目状态与 v4 一样是条目级的（2026-12-14 分档入池起 v6 也带 status），
 * 所以注册表里 itemsV6 以对象形式存；旧的「[地址]#备注」字符串写法仍可读入（按 pending 兜底）。 */
function ipv6ToBigInt(s) {
  if (typeof s !== "string") return null;
  let t = s.trim().replace(/^\[/, "").replace(/\]$/, "");
  const zone = t.indexOf("%");
  if (zone >= 0) t = t.slice(0, zone);
  if (t.indexOf(":") < 0) return null;
  const halves = t.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const nums = [];
  for (const part of head.concat(tail)) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
    nums.push(parseInt(part, 16));
  }
  let groups;
  if (halves.length === 2) {
    if (nums.length > 8) return null;
    const fill = new Array(8 - nums.length).fill(0);
    groups = head.map((x) => parseInt(x, 16)).concat(fill, tail.map((x) => parseInt(x, 16)));
  } else {
    if (nums.length !== 8) return null;
    groups = nums;
  }
  let n = 0n;
  for (const g of groups) n = (n << 16n) | BigInt(g);
  return n;
}

function parseCidr6(text) {
  if (typeof text !== "string") return null;
  const m = /^([0-9a-fA-F:]+)\/(\d{1,3})$/.exec(text.trim());
  if (!m) return null;
  const base = ipv6ToBigInt(m[1]);
  const prefix = Number(m[2]);
  if (base == null || prefix < 0 || prefix > 128) return null;
  return { cidr: text.trim(), base, prefix };
}

function inCidr6(ipBig, e) {
  const shift = BigInt(128 - e.prefix);
  return (ipBig >> shift) === (e.base >> shift);
}

function ipv4ToInt(ip) {
  if (!isIPv4(ip)) return null;
  const p = ip.split(".").map(Number);
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

const MASK32 = 0xffffffff;

function parseCidr(text) {
  if (typeof text !== "string") return null;
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(text.trim());
  if (!m) return null;
  const base = ipv4ToInt(m[1]);
  const prefix = Number(m[2]);
  if (base == null || prefix < 0 || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (MASK32 << (32 - prefix)) >>> 0;
  return { cidr: text.trim(), base: (base & mask) >>> 0, mask, prefix };
}

function inCidr(ipInt, e) {
  return ((ipInt & e.mask) >>> 0) === e.base;
}

/** 一份 CIDR 列表 → 解析后的条目；坏行单独计数，不静默吞掉 */
function parseCidrList(list) {
  const entries = [];
  const bad = [];
  for (const item of Array.isArray(list) ? list : []) {
    const e = parseCidr(item);
    if (e) entries.push(e);
    else bad.push(item);
  }
  return { entries, bad };
}

function normalizeRegistry(raw) {
  const d = raw && typeof raw === "object" ? raw : {};
  return {
    schemaVersion: Number(d.schemaVersion) || 1,
    generatedAt: d.generatedAt || "",
    note: d.note || "",
    official: {
      source: (d.official && d.official.source) || "https://www.cloudflare.com/ips-v4",
      at: (d.official && d.official.at) || "",
      sha256: (d.official && d.official.sha256) || "",
      entries: Array.isArray(d.official && d.official.entries) ? d.official.entries.slice() : [],
      entriesV6: Array.isArray(d.official && d.official.entriesV6) ? d.official.entriesV6.slice() : [],
    },
    as209242: {
      source: (d.as209242 && d.as209242.source) || "AS209242（Spectrum）",
      at: (d.as209242 && d.as209242.at) || "",
      sha256: (d.as209242 && d.as209242.sha256) || "",
      entries: Array.isArray(d.as209242 && d.as209242.entries) ? d.as209242.entries.slice() : [],
    },
    known: (Array.isArray(d.known) ? d.known : []).map((x) => ({
      id: x.id || "",
      label: x.label || x.id || "",
      url: x.url || "",
      at: x.at || "",
      note: x.note || "",
      purity: x.purity && typeof x.purity === "object" ? { ...x.purity } : null,
    })),
    pending: (Array.isArray(d.pending) ? d.pending : []).map((x) => ({
      id: x.id || "",
      label: x.label || x.id || "",
      url: x.url || "",
      at: x.at || "",
      note: x.note || "",
      count: Number(x.count) || 0,
    })),
    formalPool: d.formalPool && typeof d.formalPool === "object"
      ? {
        source: d.formalPool.source || "",
        at: d.formalPool.at || "",
        count: Number(d.formalPool.count) || 0,
        sha256: d.formalPool.sha256 || "",
        note: d.formalPool.note || "",
      }
      : null,
    batch: d.batch && typeof d.batch === "object"
      ? {
        id: d.batch.id || "",
        at: d.batch.at || "",
        note: d.batch.note || "",
        v4: Number(d.batch.v4) || 0,
        v6: Number(d.batch.v6) || 0,
        total: Number(d.batch.total) || 0,
      }
      : null,
    isolated: (Array.isArray(d.isolated) ? d.isolated : []).map((x) => ({
      id: x.id || "",
      label: x.label || x.id || "",
      source: x.source || "",
      at: x.at || "",
      batch: x.batch || "",
      status: x.status || STATUS_PENDING,
      note: x.note || "",
      items: (Array.isArray(x.items) ? x.items : []).map((it) => ({
        ip: it.ip || "",
        port: Number(it.port) || 443,
        note: it.note || "",
        at: it.at || x.at || "",
        status: it.status || x.status || STATUS_PENDING,
        blockedReason: it.blockedReason || "",
        poolNote: it.poolNote || "",
      })),
      itemsV6: (Array.isArray(x.itemsV6) ? x.itemsV6 : []).map((v) => {
        if (v && typeof v === "object") {
          return {
            ip: v.ip || "",
            port: Number(v.port) || 443,
            note: v.note || "",
            at: v.at || x.at || "",
            status: v.status || x.status || STATUS_PENDING,
            blockedReason: v.blockedReason || "",
            poolNote: v.poolNote || "",
          };
        }
        /* 1.3.18 旧写法 "[地址]#备注"：字符串没有条目级状态，按 pending 兜底 */
        const rawText = String(v || "");
        const m = /^\[?([^\]\s#]+)\]?(?:#(.*))?$/.exec(rawText);
        return {
          ip: m ? m[1] : "",
          port: 443,
          note: m && m[2] ? m[2] : "",
          at: x.at || "",
          status: STATUS_PENDING,
          blockedReason: "",
          poolNote: "",
        };
      }),
    })),
  };
}

/**
 * 一个 IP 属于哪一类「真 CF」依据：
 *   official / as209242 / null（段外）。
 * 只看这张表里的官方段与 AS209242，不引用任何上游的数据表（sinspired 的表已污染）。
 */
function classifyIp(ip, registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  if (typeof ip === "string" && ip.indexOf(":") >= 0) {
    /* v6 同样只认真 CF 官方 ips-v6 段：2026-12-14 起 v6 也能是 measured-pass，
       不补这一段的话 admissionOf 会把实测通过的 v6 判成「不在官方段」而拒入正式池。 */
    const n6 = ipv6ToBigInt(ip);
    if (n6 == null) return { ip, category: null, matchedCidr: "", source: "" };
    for (const e of (r.official.entriesV6 || [])) {
      const p = parseCidr6(e);
      if (p && inCidr6(n6, p)) return { ip, category: "official", matchedCidr: p.cidr, source: r.official.source };
    }
    return { ip, category: null, matchedCidr: "", source: "" };
  }
  const n = ipv4ToInt(ip);
  if (n == null) return { ip, category: null, matchedCidr: "", source: "" };
  const off = parseCidrList(r.official.entries).entries;
  for (const e of off) {
    if (inCidr(n, e)) return { ip, category: "official", matchedCidr: e.cidr, source: r.official.source };
  }
  const spec = parseCidrList(r.as209242.entries).entries;
  for (const e of spec) {
    if (inCidr(n, e)) return { ip, category: "as209242", matchedCidr: e.cidr, source: r.as209242.source };
  }
  return { ip, category: null, matchedCidr: "", source: "" };
}

/**
 * 验纯：对隔离池与待验源（如果带了 items）逐条做官方段 / AS209242 校验。
 * 返回 { rows, summary }，rows 每条 { source, ip, port, category, matchedCidr, pass }。
 */
function purityCheck(registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  const rows = [];
  for (const group of r.isolated) {
    for (const it of group.items) {
      const c = classifyIp(it.ip, r);
      rows.push({
        source: group.id,
        sourceLabel: group.label,
        ip: it.ip,
        port: it.port,
        status: it.status,
        category: c.category,
        matchedCidr: c.matchedCidr,
        pass: !!c.category,
      });
    }
  }
  const passed = rows.filter((x) => x.pass).length;
  return {
    rows,
    summary: {
      total: rows.length,
      passed,
      failed: rows.length - passed,
      byCategory: {
        official: rows.filter((x) => x.category === "official").length,
        as209242: rows.filter((x) => x.category === "as209242").length,
      },
    },
  };
}

/** 隔离池分组统计：待测 / 已在正式池 / 封禁 / 已实测，v4 与 v6 分开计 */
function statusCountsOf(group) {
  const items = group && Array.isArray(group.items) ? group.items : [];
  const itemsV6 = group && Array.isArray(group.itemsV6) ? group.itemsV6 : [];
  const n = (list, st) => list.filter((x) => x.status === st).length;
  return {
    total: items.length,
    pending: n(items, STATUS_PENDING),
    inFormalPool: n(items, STATUS_IN_FORMAL_POOL),
    blocked: n(items, STATUS_BLOCKED),
    measuredPass: n(items, STATUS_MEASURED_PASS),
    measuredFail: n(items, STATUS_MEASURED_FAIL),
    totalV6: itemsV6.length,
    pendingV6: n(itemsV6, STATUS_PENDING),
    measuredPassV6: n(itemsV6, STATUS_MEASURED_PASS),
    blockedV6: n(itemsV6, STATUS_BLOCKED),
  };
}

/**
 * 待实线测批次（定版口径，CLI / 面板 / 交付文档共用）：
 *   只数 status === pending-line-test 的条目，v4 与 v6 分开；三组来源分开记，永不混池。
 *   v6 自 2026-12-14 起也是条目级状态（itemsV6 对象写法），不再是「有就行」一律待测。
 * 返回 { groups: [{id,label,pending,pendingV6,inFormalPool,blocked,measuredPass,measuredPassV6,total,totalV6}],
 *        v4, v6, total（待测余量）, measuredPassV4, measuredPassV6, measuredPassTotal }
 */
function batchOf(registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  const groups = r.isolated.map((g) => {
    const c = statusCountsOf(g);
    return {
      id: g.id,
      label: g.label,
      pending: c.pending,
      pendingV6: c.pendingV6,
      inFormalPool: c.inFormalPool,
      blocked: c.blocked,
      measuredPass: c.measuredPass,
      measuredPassV6: c.measuredPassV6,
      total: c.total,
      totalV6: c.totalV6,
    };
  });
  const sum = (key) => groups.reduce((n, g) => n + g[key], 0);
  const v4 = sum("pending");
  const v6 = sum("pendingV6");
  return {
    groups,
    v4,
    v6,
    total: v4 + v6,
    measuredPassV4: sum("measuredPass"),
    measuredPassV6: sum("measuredPassV6"),
    measuredPassTotal: sum("measuredPass") + sum("measuredPassV6"),
  };
}

/** 逐条通过 / 失败清单（纯文本，CLI 与交付文档共用同一份口径） */
function formatPurityReport(result) {
  const lines = [];
  const s = result.summary;
  lines.push("验纯：" + s.total + " 条，通过 " + s.passed + " 条（官方段 " + s.byCategory.official +
    "、AS209242 " + s.byCategory.as209242 + "），失败 " + s.failed + " 条");
  for (const row of result.rows) {
    const tag = row.status === STATUS_PENDING ? "" : "  [" + row.status + "]";
    lines.push((row.pass ? "PASS " : "FAIL ") + row.ip + ":" + row.port +
      "  [" + row.source + "]" + (row.pass ? " ← " + row.matchedCidr : " ← 不在官方段 / AS209242") + tag);
  }
  return lines.join("\n");
}

/**
 * 上游准入门（常态机制，不是一次性动作）：
 *   正式池准入 = 分类为 official / as209242 + 状态 measured-pass（Lei 实线测通过）；
 *   隔离池准入可以低风险先入（来源明确 + 在官方段内），但永不直接进正式池。
 *   已在正式池（in-formal-pool）与封禁（blocked）的条目永不再进待测清单。
 * 返回 { admit, reason, category, matchedCidr }
 */
function admissionOf(item, registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  const c = classifyIp(item && item.ip, r);
  const status = (item && item.status) || "pending-line-test";
  if (status === STATUS_BLOCKED) {
    const why = (item && item.blockedReason) || "purity-failed";
    return {
      admit: false,
      reason: "已封禁（" + why + "）：不入池，也不回待测清单",
      category: c.category,
      matchedCidr: c.matchedCidr,
    };
  }
  if (status === STATUS_IN_FORMAL_POOL) {
    return {
      admit: false,
      reason: "已在正式池：不进待测清单，也不重复实线测",
      category: c.category,
      matchedCidr: c.matchedCidr,
    };
  }
  if (!c.category) {
    return { admit: false, reason: "不在官方 ips-v4 段内，也不是 AS209242 段", category: null, matchedCidr: "" };
  }
  if (FORMAL_STATUSES.indexOf(status) < 0) {
    return {
      admit: false,
      reason: status === STATUS_MEASURED_FAIL
        ? "试跑未通过"
        : (ISOLATED_STATUSES.indexOf(status) < 0 ? "状态不在准入取值内：" + status : "待 Lei 实线测（隔离观察池）"),
      category: c.category,
      matchedCidr: c.matchedCidr,
    };
  }
  return { admit: true, reason: "官方段/AS209242 + Lei 实线测通过", category: c.category, matchedCidr: c.matchedCidr };
}

/**
 * 上游同步后的条目状态（硬规则，防回滚）：
 *   已有结论的状态（blocked / in-formal-pool / measured-pass / measured-fail）一律保持，
 *   上游再怎么发同一批 IP，也不得把它们拉回 pending-line-test；其余按上游默认进 pending。
 *   验纯失败的条目即使上游重新出现，也直接落到 blocked。
 * 返回 { status, changed, reason }
 */
function syncStatusOf(existing, upstream, registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  const prev = existing && existing.status ? existing.status : "";
  const want = (upstream && upstream.status) || STATUS_PENDING;
  if (prev && STICKY_STATUSES.indexOf(prev) >= 0) {
    return { status: prev, changed: false, reason: "已有结论，上游同步不降级" };
  }
  const c = classifyIp(upstream && upstream.ip, r);
  if (!c.category && want === STATUS_PENDING) {
    return { status: STATUS_BLOCKED, changed: prev !== STATUS_BLOCKED, reason: "验纯失败（不在官方段 / AS209242），落 blocked" };
  }
  return { status: want, changed: prev !== want, reason: "按上游默认" };
}

/**
 * 合并一次上游同步：返回新条目表（不修改入参）。
 *   已有条目按 syncStatusOf 保持结论；新条目按上游状态与验纯结果入表。
 */
function mergeSync(existingItems, upstreamItems, registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  const byIp = new Map();
  for (const it of Array.isArray(existingItems) ? existingItems : []) byIp.set(it.ip, { ...it });
  for (const up of Array.isArray(upstreamItems) ? upstreamItems : []) {
    if (!up || !up.ip) continue;
    const prev = byIp.get(up.ip) || null;
    const s = syncStatusOf(prev, up, r);
    const next = prev
      ? { ...prev, ...up, status: s.status, blockedReason: s.status === STATUS_BLOCKED ? (prev.blockedReason || "purity-failed") : (prev.blockedReason || "") }
      : { ip: up.ip, port: Number(up.port) || 443, note: up.note || "", at: up.at || "", status: s.status, blockedReason: s.status === STATUS_BLOCKED ? "purity-failed" : "" };
    byIp.set(up.ip, next);
  }
  return Array.from(byIp.values());
}

/** 五分类汇总表（面板与交付文档共用） */
function buildTable(registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  const isoItems = r.isolated.reduce((acc, g) => acc.concat(g.items), []);
  const counts = {
    official: r.official.entries.length,
    as209242: r.as209242.entries.length,
    known: r.known.length,
    pending: r.pending.length,
    isolated: isoItems.length,
  };
  const isoPending = isoItems.filter((x) => x.status === STATUS_PENDING).length;
  const isoInPool = isoItems.filter((x) => x.status === STATUS_IN_FORMAL_POOL).length;
  const isoBlocked = isoItems.filter((x) => x.status === STATUS_BLOCKED).length;
  const ats = {
    official: r.official.at,
    as209242: r.as209242.at,
    known: r.known.reduce((acc, x) => (x.at && x.at > acc ? x.at : acc), ""),
    pending: r.pending.reduce((acc, x) => (x.at && x.at > acc ? x.at : acc), ""),
    isolated: r.isolated.reduce((acc, g) => (g.at && g.at > acc ? g.at : acc), ""),
  };
  return CATEGORIES.map((c) => ({
    key: c.key,
    label: c.label,
    note: c.note,
    count: counts[c.key],
    at: ats[c.key] || "",
    ...(c.key === "isolated"
      ? { pendingCount: isoPending, inFormalPoolCount: isoInPool, blockedCount: isoBlocked }
      : {}),
  }));
}

/** 结果行的条目级溯源：来源键 → { label, at }（来源未知时给「候选池」） */
function provenanceOf(ip, sourceKey, label, at) {
  return {
    ip: ip || "",
    source: sourceKey || "pool",
    label: label || "候选池",
    at: at || "",
  };
}

module.exports = {
  CATEGORIES,
  STATUS_PENDING,
  STATUS_IN_FORMAL_POOL,
  STATUS_BLOCKED,
  STATUS_MEASURED_PASS,
  STATUS_MEASURED_FAIL,
  FORMAL_STATUSES,
  TESTABLE_STATUSES,
  IN_FORMAL_POOL_STATUSES,
  BLOCKED_STATUSES,
  STICKY_STATUSES,
  ISOLATED_STATUSES,
  isIPv4,
  ipv4ToInt,
  parseCidr,
  inCidr,
  parseCidrList,
  normalizeRegistry,
  classifyIp,
  purityCheck,
  formatPurityReport,
  statusCountsOf,
  batchOf,
  admissionOf,
  syncStatusOf,
  mergeSync,
  buildTable,
  provenanceOf,
};
