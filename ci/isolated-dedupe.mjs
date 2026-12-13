#!/usr/bin/env node
/**
 * ci/isolated-dedupe.mjs — 隔离池对正式池全量去重（1.3.18 终审修复，硬门）
 *
 * 为什么要有：ducky 2026-12-13 终审指出——隔离池里有些 IP 其实已经躺在正式池里，
 * 直接进待测清单会让 Lei 重复实线测已知 IP；这份脚本把「正式池全量 IP」和隔离池逐条比对，
 * 命中的标 in-formal-pool（不进待测清单），未命中的留 pending-line-test。
 *
 * 正式池是应用运行时的那份池（Lei 机器上的导出，本仓库不随代码存池快照），
 * 所以池文件由调用方给：一行一个 IP，容忍 `ip:port`、`ip#备注`、`[v6]#备注` 写法。
 *
 * 用法：
 *   node ci/isolated-dedupe.mjs --pool <正式池文件>            # 只报告：每组的已在池 / 真新增
 *   node ci/isolated-dedupe.mjs --pool <file> --check          # 与注册表已标状态比对，不一致退出码 1
 *   node ci/isolated-dedupe.mjs --hits --pool <清单> --check   # 输入不是全量池、只是「已在池 IP 清单」（ducky 去重清单）
 *   node ci/isolated-dedupe.mjs --hits --pool <清单> --pool-count 14033 --write --label "ducky 2026-12-04 池快照"
 *   node ci/isolated-dedupe.mjs --pool <file> --write          # 把比对结果写回 config/source-registry.json
 *   node ci/isolated-dedupe.mjs --pool <file> --write --label "ducky 本地正式池导出（2026-12-13）"
 *   node ci/isolated-dedupe.mjs --pool <file> --check --registry /tmp/copy.json   # 对副本验/写（测试用）
 *
 * 规则（写死的，不因池文件不同而变）：
 *   - 命中正式池 → in-formal-pool（不再进待测清单，也不再让 Lei 重测）
 *   - 未命中且状态是 pending-line-test → 保持 pending-line-test
 *   - 已是 blocked / measured-pass / measured-fail 的条目，去重不覆盖它们的结论（blocked 优先）
 *   - 每组来源分开记，永不混池；v6 条目不经这份脚本（池文件是 v4）
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const registryMod = require(path.join(ROOT, "youxuan-desktop", "registry.js"));

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : fallback;
}
function has(name) {
  return process.argv.slice(2).includes(name);
}

const poolPath = argOf("--pool", "");
if (!poolPath || !fs.existsSync(poolPath)) {
  console.error("需要 --pool <正式池文件>（一行一个 IP；不存在：" + poolPath + "）");
  process.exit(2);
}

const IPv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
function ipsOf(text) {
  const out = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    // 容忍 ip:port / ip#note / 逗号与空白分隔
    for (const m of s.matchAll(/(?:\d{1,3}\.){3}\d{1,3}/g)) {
      if (IPv4.test(m[0])) out.add(m[0]);
    }
  }
  return out;
}

const poolText = fs.readFileSync(poolPath, "utf8");
const pool = ipsOf(poolText);
const poolSha = crypto.createHash("sha256").update(poolText, "utf8").digest("hex");
const hitsOnly = has("--hits"); /* 文件只列「命中正式池的 IP」（ducky 手上的去重清单），不是全量池 */
const poolCount = Number(argOf("--pool-count", 0)) || pool.size;

const registryPath = argOf("--registry", path.join(ROOT, "youxuan-desktop", "config", "source-registry.json"));
if (!fs.existsSync(registryPath)) {
  console.error("找不到来源注册表：" + registryPath);
  process.exit(2);
}
const raw = JSON.parse(fs.readFileSync(registryPath, "utf8"));
const registry = registryMod.normalizeRegistry(raw);

const report = [];
for (const g of registry.isolated) {
  const inPool = [];
  const fresh = [];
  const frozen = [];
  for (const it of g.items) {
    if (it.status === registryMod.STATUS_BLOCKED) {
      frozen.push(it);
      continue;
    }
    if (pool.has(it.ip)) inPool.push(it);
    else fresh.push(it);
  }
  report.push({
    id: g.id,
    label: g.label,
    total: g.items.length,
    inPool: inPool.length,
    fresh: fresh.length,
    blocked: frozen.length,
    inPoolIps: inPool.map((x) => x.ip),
    freshIps: fresh.map((x) => x.ip),
  });
}

const fmt = report.map((r) => "  " + r.id + "：" + r.total + " 条 → 已在正式池 " + r.inPool +
  " / 真新增 " + r.fresh + (r.blocked ? " / blocked " + r.blocked : "")).join("\n");
const totalInPool = report.reduce((n, r) => n + r.inPool, 0);
const totalFresh = report.reduce((n, r) => n + r.fresh, 0);

console.log("正式池：" + poolPath + "\n  " + (hitsOnly ? "命中清单 " : "唯一 IPv4 ") + pool.size + " 条 · 池总量 " + poolCount +
  (hitsOnly ? "（清单模式：只列已在正式池的 IP）" : " · sha256 " + poolSha.slice(0, 12) + "…"));
console.log("去重结果（v4，按来源分组）:\n" + fmt);
console.log("合计：已在正式池 " + totalInPool + " 条 / 真新增 " + totalFresh + " 条");

const batch = registryMod.batchOf(registry);
console.log("去重后待测批次：v4 " + totalFresh + " 条（" + report.map((r) => r.id + " " + r.fresh).join(" + ") +
  "）+ v6 " + batch.v6 + " 条 = " + (totalFresh + batch.v6) + " 条" +
  (batch.v4 === totalFresh ? "（与注册表现状一致）" : "（注册表现状 v4 " + batch.v4 + " 条，未写回）"));

if (has("--check")) {
  const mismatch = [];
  for (const g of registry.isolated) {
    for (const it of g.items) {
      if (it.status === registryMod.STATUS_BLOCKED) continue;
      const marked = it.status === registryMod.STATUS_IN_FORMAL_POOL;
      const should = pool.has(it.ip);
      if (should !== marked) {
        mismatch.push(g.id + " " + it.ip + "：注册表 " + it.status + " ≠ 清单比对 " +
          (should ? registryMod.STATUS_IN_FORMAL_POOL : registryMod.STATUS_PENDING));
      }
    }
  }
  if (mismatch.length) {
    console.log("CHECK 不一致 " + mismatch.length + " 条：");
    mismatch.slice(0, 40).forEach((m) => console.log("  " + m));
    process.exitCode = 1;
  } else {
    console.log("CHECK OK：注册表里 in-formal-pool / pending 标记与这份池完全一致");
  }
}

if (has("--write")) {
  const at = new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, "+08:00");
  const label = argOf("--label", path.basename(poolPath));
  for (const g of raw.isolated || []) {
    for (const it of g.items || []) {
      const norm = registry.isolated.find((x) => x.id === g.id);
      const cur = norm && norm.items.find((x) => x.ip === it.ip);
      if (!cur || cur.status === registryMod.STATUS_BLOCKED) continue;
      if ([registryMod.STATUS_MEASURED_PASS, registryMod.STATUS_MEASURED_FAIL].indexOf(cur.status) >= 0) continue;
      if (pool.has(it.ip)) {
        it.status = registryMod.STATUS_IN_FORMAL_POOL;
        it.poolNote = "已在正式池快照内命中（" + at + "）；不进待测清单、不重复实线测";
      } else if (it.status === registryMod.STATUS_IN_FORMAL_POOL) {
        it.status = registryMod.STATUS_PENDING;
        it.poolNote = "";
      }
    }
  }
  raw.formalPool = {
    source: label,
    at,
    count: poolCount,
    sha256: hitsOnly ? "" : poolSha,
    note: (hitsOnly
      ? "命中清单模式：输入文件只列「已在正式池的 IP」，池总量" + poolCount + " 条由 --pool-count 记录；复验：node ci/isolated-dedupe.mjs --hits --pool <同一清单> --check"
      : "全量池模式：池快照" + poolCount + " 条；复验：node ci/isolated-dedupe.mjs --pool <同一文件> --check") +
      "。仓库不存池快照。",
  };
  const after = registryMod.batchOf(registryMod.normalizeRegistry(raw));
  /* 定版批次字段跟着实算走（写回后 batch 与条目状态不能两张皮） */
  const prevBatch = raw.batch && typeof raw.batch === "object" ? raw.batch : {};
  raw.batch = {
    id: prevBatch.id || "line-test-batch",
    at: prevBatch.at || at,
    note: (prevBatch.note || "待实线测批次（去重后实算）；三组来源分开记、永不混池。") ,
    v4: after.v4,
    v6: after.v6,
    total: after.total,
  };
  fs.writeFileSync(registryPath, JSON.stringify(raw, null, 2) + "\n");
  console.log("已写回 " + path.relative(ROOT, registryPath) + "：待测 v4 " + after.v4 + " + v6 " + after.v6 +
    " = " + after.total + " 条（" + after.groups.map((x) => x.id + " " + x.pending).join(" + ") + "）");
}
