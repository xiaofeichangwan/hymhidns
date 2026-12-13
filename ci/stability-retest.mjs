#!/usr/bin/env node
/**
 * ci/stability-retest.mjs — MIKASA v1.1.1「IP 延迟稳定性复测」的复测数据产出（1.3.18）
 *
 * 背景：MIKASA-OPTIMIZER v1.1.1 的「下载测速候选的稳定性复测」已在 1.3.15 同步（代码原创，
 * 见 desktop.js __yxStabilityStage / renderer stabilityPctOf）。ducky 2026-12-13 复核条件第 6 条
 * 把它列为 1.3.18 桌面端交付项：验收标准 = 复测数据 + 与历史基线对比的稳定性结论。
 *
 * 这个脚本就是那份数据：对一组 IP 各做 N 轮探测（默认 3 轮 × 每轮 3 次），按我们自己的口径算
 * 成功率和抖动（最近 10 个有效样本的样本标准差，分母 n−1），输出 JSON + Markdown 表。
 *
 * 用法：
 *   node ci/stability-retest.mjs                       # 默认 6 个 P0 IP + 线路榜基线 IP
 *   node ci/stability-retest.mjs --ips a,b,c --rounds 3 --probe 3
 *   node ci/stability-retest.mjs --baseline ../attachments/2026-12-08/youxuan-狩猎记录-电信公司-工作时间-20261207-1000-*.csv
 *
 * 观测点说明：脚本在本机（云沙箱 / 你的电脑）跑，测的是「本机 → IP」。与历史基线的线路结论只在
 * 同一观测点、同一线路上才可比；跨观测点只能比「稳定性口径是否可复现」，脚本会把这一点写进输出。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const probe = require(path.join(ROOT, "youxuan-desktop", "probe.js"));

function arg(name, def) {
  const i = process.argv.indexOf(name);
  if (i < 0) return def;
  return process.argv[i + 1] != null ? process.argv[i + 1] : def;
}

/* 默认集合：P0 6 条两档重叠 IP + 按线建池基线里电信/联通两侧的对照 IP */
const DEFAULT_IPS = [
  "162.159.128.34", "162.159.128.41", "162.159.128.90", "162.159.128.113",
  "162.159.160.235", "104.18.46.111",
  "172.64.229.87", "172.64.229.81", "172.64.229.100", "172.64.229.251",
];
const ips = String(arg("--ips", DEFAULT_IPS.join(","))).split(",").map((s) => s.trim()).filter(Boolean);
const rounds = Math.max(1, Math.min(10, Math.round(Number(arg("--rounds", "3")) || 3)));
const perRound = Math.max(1, Math.min(10, Math.round(Number(arg("--probe", "3")) || 3)));
const timeoutMs = Math.max(500, Math.round(Number(arg("--timeout", "3000")) || 3000));
const baselinePath = arg("--baseline", "");

function stddev(nums) {
  const s = nums.filter((n) => typeof n === "number" && isFinite(n));
  if (s.length < 2) return null;
  const m = s.reduce((a, b) => a + b, 0) / s.length;
  const v = s.reduce((a, b) => a + (b - m) * (b - m), 0) / (s.length - 1);
  return Math.round(Math.sqrt(v) * 10) / 10;
}

function median(nums) {
  const s = nums.filter((n) => typeof n === "number" && isFinite(n)).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function parseBaselineCsv(file) {
  const out = {};
  if (!file || !fs.existsSync(file)) return out;
  const lines = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
  const head = (lines.shift() || "").split(",");
  const col = (name) => head.findIndex((h) => h.indexOf(name) >= 0);
  const ip1 = col("IP");
  const lat = col("终点延迟");
  for (const line of lines) {
    if (!line.trim()) continue;
    const c = line.split(",");
    const ip = (c[ip1] || "").trim();
    const v = Number((c[lat] || "").trim());
    if (ip && isFinite(v) && v > 0) out[ip] = v;
  }
  return out;
}

const rows = [];
for (const ip of ips) {
  const samples = [];
  let fail = 0;
  for (let r = 0; r < rounds; r++) {
    for (let k = 0; k < perRound; k++) {
      const res = await probe.probeOnce(ip, { timeoutMs });
      if (res && res.ok && typeof res.ms === "number") samples.push(res.ms);
      else fail += 1;
    }
  }
  const med = median(samples);
  const jitter = stddev(samples.slice(-10));
  const attempts = rounds * perRound;
  rows.push({
    ip,
    attempts,
    ok: samples.length,
    fail,
    successPct: Math.round((samples.length / attempts) * 100),
    medianMs: med,
    jitterMs: jitter,
    samples,
  });
}

/* 与历史基线对比（同一 IP 的终点延迟）；跨观测点只写差异，不下线路结论 */
const baseline = parseBaselineCsv(baselinePath);
for (const row of rows) {
  if (baseline[row.ip] != null && row.medianMs != null) {
    row.baselineMs = baseline[row.ip];
    row.deltaPct = Math.round(((row.medianMs - row.baselineMs) / row.baselineMs) * 1000) / 10;
  }
}

const okRows = rows.filter((x) => x.successPct === 100);
const summary = {
  generatedAt: new Date().toISOString(),
  vantage: "本机（云沙箱 / 用户电脑）→ 目标 IP，下页 note 说明可比范围",
  rounds,
  perRound,
  timeoutMs,
  total: rows.length,
  fullSuccess: okRows.length,
  withJitter: rows.filter((x) => x.jitterMs != null).length,
  note: "抖动 = 同一 IP 最近 10 个有效样本的样本标准差（分母 n−1），与 1.3.15 稳定性复测 / 狩猎记录表同一口径。跨观测点或跨线路时延迟绝对值不可比，只验证口径可复现；线路结论一律以同一观测点的历史基线为准。",
};

const outJson = process.argv.includes("--json");
if (outJson) {
  console.log(JSON.stringify({ summary, rows }, null, 2));
} else {
  console.log("# MIKASA v1.1.1 稳定性复测（1.3.18）\n");
  console.log("观测点：" + summary.vantage + "；每 IP " + rounds + " 轮 × " + perRound + " 次，超时 " + timeoutMs + "ms。\n");
  console.log("| IP | 成功/尝试 | 成功率 | 中位延迟 ms | 抖动 σ ms | 历史基线 ms | 差异 |");
  console.log("|---|---|---|---|---|---|---|");
  for (const r of rows) {
    console.log("| " + r.ip + " | " + r.ok + "/" + r.attempts + " | " + r.successPct + "% | " +
      (r.medianMs == null ? "—" : r.medianMs) + " | " + (r.jitterMs == null ? "—" : r.jitterMs) + " | " +
      (r.baselineMs == null ? "—" : r.baselineMs) + " | " + (r.deltaPct == null ? "—" : (r.deltaPct > 0 ? "+" : "") + r.deltaPct + "%") + " |");
  }
  console.log("\n结论要点：全部成功 " + summary.fullSuccess + "/" + summary.total + "；能算抖动 " + summary.withJitter + "/" + summary.total + "。");
  console.log(summary.note);
}
