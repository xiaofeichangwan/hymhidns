#!/usr/bin/env node
/**
 * ci/purity-check.mjs — 来源注册表的脚本化验纯入口（1.3.18）
 *
 * 为什么要有：ducky 2026-12-13 复核条件第 1 条——「验纯必须脚本化可复核：
 * 官方段/AS209242 范围校验，输出逐条通过/失败清单，不写『验纯完成』式表述」。
 * 这个脚本就是那份清单：读 config/source-registry.json，对隔离池每一条做
 * 官方 ips-v4 / AS209242 段校验，逐条打印 PASS / FAIL，并给出分类计数。
 *
 * 用法：
 *   node ci/purity-check.mjs                 # 打印逐条清单
 *   node ci/purity-check.mjs --json          # 机器可读
 *   node ci/purity-check.mjs --strict        # 有任何 FAIL 时退出码 1
 *   node ci/purity-check.mjs --check-official # 现拉官方 ips-v4 比对注册表 sha256
 *
 * 只读公开数据；不联网也能跑（注册表里自带官方段快照）。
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

function arg(name) {
  return process.argv.slice(2).includes(name);
}

const registryPath = path.join(ROOT, "youxuan-desktop", "config", "source-registry.json");
if (!fs.existsSync(registryPath)) {
  console.error("找不到来源注册表：" + registryPath);
  process.exit(2);
}
const registry = registryMod.normalizeRegistry(JSON.parse(fs.readFileSync(registryPath, "utf8")));

if (arg("--check-official")) {
  try {
    const res = await fetch("https://www.cloudflare.com/ips-v4", { headers: { "User-Agent": "youxuan-purity-check/1" } });
    if (!res.ok) throw new Error("http-" + res.status);
    const v4 = await res.text();
    const res6 = await fetch("https://www.cloudflare.com/ips-v6", { headers: { "User-Agent": "youxuan-purity-check/1" } });
    const v6 = res6.ok ? await res6.text() : "";
    const sha = crypto.createHash("sha256").update(v4 + v6, "utf8").digest("hex");
    const same = registry.official.sha256 === sha;
    console.log((same ? "OK  " : "DIFF") + " 官方段与注册表快照" + (same ? "一致" : "不一致") +
      "（注册表 " + registry.official.sha256.slice(0, 12) + "… / 实拉 " + sha.slice(0, 12) + "…）");
    if (!same) process.exitCode = arg("--strict") ? 1 : 0;
  } catch (e) {
    console.error("官方段实拉失败：" + (e && e.message ? e.message : e));
    process.exitCode = 2;
  }
}

const result = registryMod.purityCheck(registry);

if (arg("--json")) {
  console.log(JSON.stringify({ summary: result.summary, rows: result.rows }, null, 2));
} else {
  console.log(registryMod.formatPurityReport(result));
  console.log("");
  console.log("隔离池分组：" + registry.isolated.map((g) => g.id + " " + g.items.length + " 条（" + g.status + "）").join(" · "));
  console.log("准入规则：官方段或 AS209242 + Lei 实线测通过才进正式池；隔离池永不与正式池混池。");
}

if (arg("--strict") && result.summary.failed > 0) process.exitCode = 1;
