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

const FORMAL_STATUSES = ["measured-pass"];
const ISOLATED_STATUSES = ["pending-line-test", "measured-fail", "measured-pass"];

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
    isolated: (Array.isArray(d.isolated) ? d.isolated : []).map((x) => ({
      id: x.id || "",
      label: x.label || x.id || "",
      source: x.source || "",
      at: x.at || "",
      batch: x.batch || "",
      status: x.status || "pending-line-test",
      note: x.note || "",
      items: (Array.isArray(x.items) ? x.items : []).map((it) => ({
        ip: it.ip || "",
        port: Number(it.port) || 443,
        note: it.note || "",
        at: it.at || x.at || "",
        status: it.status || x.status || "pending-line-test",
      })),
      itemsV6: Array.isArray(x.itemsV6) ? x.itemsV6.slice() : [],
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

/** 逐条通过 / 失败清单（纯文本，CLI 与交付文档共用同一份口径） */
function formatPurityReport(result) {
  const lines = [];
  const s = result.summary;
  lines.push("验纯：" + s.total + " 条，通过 " + s.passed + " 条（官方段 " + s.byCategory.official +
    "、AS209242 " + s.byCategory.as209242 + "），失败 " + s.failed + " 条");
  for (const row of result.rows) {
    lines.push((row.pass ? "PASS " : "FAIL ") + row.ip + ":" + row.port +
      "  [" + row.source + "]" + (row.pass ? " ← " + row.matchedCidr : " ← 不在官方段 / AS209242"));
  }
  return lines.join("\n");
}

/**
 * 上游准入门（常态机制，不是一次性动作）：
 *   正式池准入 = 分类为 official / as209242 + 状态 measured-pass（Lei 实线测通过）；
 *   隔离池准入可以低风险先入（来源明确 + 在官方段内），但永不直接进正式池。
 * 返回 { admit, reason, category, matchedCidr }
 */
function admissionOf(item, registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  const c = classifyIp(item && item.ip, r);
  const status = (item && item.status) || "pending-line-test";
  if (!c.category) {
    return { admit: false, reason: "不在官方 ips-v4 段内，也不是 AS209242 段", category: null, matchedCidr: "" };
  }
  if (FORMAL_STATUSES.indexOf(status) < 0) {
    return {
      admit: false,
      reason: status === "measured-fail" ? "试跑未通过" : "待 Lei 实线测（隔离观察池）",
      category: c.category,
      matchedCidr: c.matchedCidr,
    };
  }
  if (ISOLATED_STATUSES.indexOf(status) < 0 && FORMAL_STATUSES.indexOf(status) < 0) {
    return { admit: false, reason: "状态不在准入取值内：" + status, category: c.category, matchedCidr: c.matchedCidr };
  }
  return { admit: true, reason: "官方段/AS209242 + Lei 实线测通过", category: c.category, matchedCidr: c.matchedCidr };
}

/** 五分类汇总表（面板与交付文档共用） */
function buildTable(registry) {
  const r = registry && registry.official ? registry : normalizeRegistry(registry);
  const counts = {
    official: r.official.entries.length,
    as209242: r.as209242.entries.length,
    known: r.known.length,
    pending: r.pending.length,
    isolated: r.isolated.reduce((n, g) => n + g.items.length, 0),
  };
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
  FORMAL_STATUSES,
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
  admissionOf,
  buildTable,
  provenanceOf,
};
