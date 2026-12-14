/**
 * v1318-fix.test.js — 1.3.18 终审修复的回归测试（隔离池去重 / 验纯失败封禁 / 定版批次）
 *
 * 立这些用例的因由（ducky 2026-12-13 终审 §二.1，硬门）：
 *   ① 已在正式池的 IP 不得进待测清单，不让 Lei 重测已知 IP；
 *   ② 验纯失败的 4 条 104.29.* 必须落 blocked，且后续上游同步不得把它们拉回 pending；
 *   ③ 定版批次 = 114 条 v4（11 + 22 + 81）+ 22 条 v6 = 136 条，三组来源分开记、永不混池；
 *      2026-12-14 分档入池 53 条（47 v4 + 6 v6）后，待测余量 83 条（67 v4 + 16 v6）。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const registry = require("../registry.js");

const ROOT = path.join(__dirname, "..");
const REPO = path.join(ROOT, "..");
const REG_PATH = path.join(ROOT, "config", "source-registry.json");
const RAW = JSON.parse(fs.readFileSync(REG_PATH, "utf8"));
const REG = registry.normalizeRegistry(RAW);

const PUIRTY_FAILS = ["104.29.111.26", "104.29.124.28", "104.29.125.105", "104.29.126.155"];

/* ducky 2026-12-13《luckyops 去重清单》：对 14,033 条正式池快照逐条比对的结果，原样锁进测试 */
const DUCKY_IN_POOL = [
  "172.64.229.199", "104.24.67.160", "104.25.50.83", "104.27.104.130", "104.25.50.28",
  "104.24.81.215", "104.24.61.238", "104.25.212.84", "104.25.50.164", "104.24.20.63",
  "172.66.168.229", "104.25.85.118", "104.25.207.232", "104.27.92.182", "104.24.147.172",
  "104.27.104.119", "104.25.86.76", "104.27.194.186", "104.25.241.24", "104.27.104.61",
  "104.21.80.59", "103.31.4.204", "104.24.147.70", "104.24.81.41", "162.159.224.107",
  "104.25.212.159", "104.20.28.121", "104.24.252.88", "104.26.11.125", "162.159.237.115",
  "162.159.90.138", "162.159.224.137", "162.159.90.88", "104.24.132.152", "172.64.229.219",
  "172.64.79.51", "104.27.199.149",
];
const DUCKY_NEW = [
  "104.27.115.53", "162.159.237.33", "104.19.135.191", "104.27.23.53", "104.25.3.52",
  "104.26.1.201", "104.25.15.36", "162.159.90.194", "104.18.206.164", "104.24.187.222",
  "104.21.80.245", "172.64.79.208", "104.24.132.166", "104.18.38.54", "104.19.233.38",
  "104.25.58.170", "104.21.80.236", "162.159.237.243", "104.16.125.139", "104.19.107.128",
  "104.17.230.186", "104.16.236.237",
];

test("待测批次：分档入池后余 67 条 v4 + 16 条 v6 = 83 条，三组分开记", () => {
  const b = registry.batchOf(REG);
  assert.deepEqual(b.groups.map((g) => g.id), ["linux0922", "luckyops", "mystvbox-vipmc838"]);
  assert.equal(b.groups[0].pending, 10, "linux0922：15 条里 4 条封禁 + 1 条实测通过，剩 10 条待测");
  assert.equal(b.groups[1].pending, 19, "luckyops：59 条里 37 条已在正式池 + 3 条实测通过，剩 19 条待测");
  assert.equal(b.groups[2].pending, 38, "mystvbox+vipmc838：81 条 v4 里 43 条实测通过，剩 38 条待测");
  assert.equal(b.groups[2].pendingV6, 16, "22 条 v6 里 6 条实测通过，剩 16 条待测");
  assert.equal(b.v4, 67);
  assert.equal(b.v6, 16);
  assert.equal(b.total, 83);
  /* 2026-12-14 分档入池：53 条 measured-pass；定版 136 = 83 待测 + 53 已通过 */
  assert.equal(b.measuredPassV4, 47);
  assert.equal(b.measuredPassV6, 6);
  assert.equal(b.measuredPassTotal, 53);
  assert.equal(b.total + b.measuredPassTotal, 136);
});

/* ================= 2026-12-14 分档入池批复（电信 ≤400ms 35 条 ∪ 联通 Top 20 中不在上表的 18 条 = 53 条） =================
 * 批复原文：attachments/2026-12-14/隔离池分档入池批复（Lei 已批）。清单原样锁在这里：
 * 谁把某条改回 pending、或把 80 条慢的混进来，这条用例立刻红。
 */
const TIER_PASS_V4 = [
  "104.17.131.49", "104.17.135.180", "104.17.138.61", "104.17.141.195",
  "104.17.150.210", "104.17.153.150", "104.18.35.246", "104.18.38.54",
  "104.18.39.16", "104.18.41.56", "104.18.46.185", "104.18.47.74",
  "104.20.56.169", "104.24.66.200", "104.25.15.36", "104.25.3.52",
  "104.26.6.175", "104.27.107.212", "108.162.198.176", "108.162.198.74",
  "162.159.160.132", "162.159.160.158", "162.159.17.221", "162.159.237.27",
  "162.159.39.185", "162.159.44.252", "162.159.8.75", "172.64.144.12",
  "172.64.146.90", "172.64.150.109", "172.64.151.156", "172.64.151.172",
  "172.64.153.86", "172.64.154.95", "172.64.156.86", "172.64.157.183",
  "172.64.157.64", "172.64.158.37", "172.64.229.10", "172.64.229.13",
  "172.64.229.212", "172.64.229.26", "172.64.229.44", "172.64.52.49",
  "172.64.52.81", "172.64.53.27", "172.64.53.69",
];
const TIER_PASS_V6 = [
  "2606:4700:4405::18cb:4daf", "2606:4700:4406::8585:e56b", "2606:4700:440a::9f62:c8b7", "2a06:98c1:3102:dfc4:804d:77b6:70e2:baf3",
  "2a06:98c1:3108:cb60:6610:ed8e:7ae4:8368", "2a06:98c1:310b:39b:f8af:f6b5:8817:e7a4",
];

test("分档入池：53 条（47 v4 + 6 v6）标 measured-pass，与批复清单逐条一致", () => {
  const iso = REG.isolated;
  const passV4 = iso.reduce((a, g) => a.concat(g.items
    .filter((x) => x.status === registry.STATUS_MEASURED_PASS).map((x) => x.ip)), []).sort();
  const passV6 = iso.reduce((a, g) => a.concat(g.itemsV6
    .filter((x) => x.status === registry.STATUS_MEASURED_PASS).map((x) => x.ip)), []).sort();
  assert.equal(passV4.length, 47, "v4 实测通过 47 条");
  assert.equal(passV6.length, 6, "v6 实测通过 6 条");
  assert.deepEqual(passV4, TIER_PASS_V4.slice().sort());
  assert.deepEqual(passV6, TIER_PASS_V6.slice().sort());
  /* 每条都带实测依据：note 写延迟 / 路线，poolNote 写状态与入池口径，不写没有证据的表述 */
  iso.forEach((g) => {
    g.items.concat(g.itemsV6).filter((x) => x.status === registry.STATUS_MEASURED_PASS).forEach((x) => {
      assert.ok(/实测/.test(x.note), x.ip + " 的 note 缺实测依据");
      assert.ok(/measured-pass/.test(x.poolNote), x.ip + " 的 poolNote 缺状态说明");
    });
  });
});

test("分档入池：电信未过的 3 条留 pending-line-test，本批一条都不标 measured-fail", () => {
  const notPassed = ["172.64.79.208", "2606:4700:8ca1::c9ae:bf8f", "2606:4700:8ca5::dc34:c624"];
  const all = REG.isolated.reduce((a, g) => a.concat(g.items, g.itemsV6), []);
  notPassed.forEach((ip) => {
    const it = all.find((x) => x.ip === ip);
    assert.ok(it, ip + " 不在注册表里");
    assert.equal(it.status, registry.STATUS_PENDING, ip + " 单线一次超时不标失败，等联通补测");
  });
  assert.equal(all.filter((x) => x.status === registry.STATUS_MEASURED_FAIL).length, 0,
    "粘性状态单线一次超时太狠，本批不标 measured-fail");
  assert.equal(all.filter((x) => x.status === registry.STATUS_PENDING).length, 83, "余 83 条全部留待测");
});

test("v6 条目也是条目级状态：验纯认官方 ips-v6 段，measured-pass 才准进正式池", () => {
  const g = REG.isolated.find((x) => x.id === "mystvbox-vipmc838");
  const pass = g.itemsV6.find((x) => x.status === registry.STATUS_MEASURED_PASS);
  const pending = g.itemsV6.find((x) => x.status === registry.STATUS_PENDING);
  assert.equal(registry.classifyIp(pass.ip, REG).category, "official");
  assert.equal(registry.classifyIp(pass.ip, REG).matchedCidr, "2606:4700::/32");
  assert.equal(registry.admissionOf(pass, REG).admit, true, "实测通过的 v6 必须能进正式池");
  assert.equal(registry.admissionOf(pending, REG).admit, false);
  assert.ok(/待 Lei 实线测/.test(registry.admissionOf(pending, REG).reason));
  /* 段外 / 写坏的一律不认；方括号写法要能认 */
  assert.equal(registry.classifyIp("2606:4701:1::1", REG).category, null);
  assert.equal(registry.classifyIp("2a07:98c1::1", REG).category, null);
  assert.equal(registry.classifyIp("[2606:4700:1::1]", REG).category, "official");
});

test("v6 旧写法「[地址]#备注」仍能读入（没有条目级状态时按 pending 兜底）", () => {
  const legacy = registry.normalizeRegistry({ isolated: [{ id: "legacy", itemsV6: ["[2606:4700::1]#CUCC"] }] });
  const it = legacy.isolated[0].itemsV6[0];
  assert.equal(it.ip, "2606:4700::1");
  assert.equal(it.note, "CUCC");
  assert.equal(it.status, registry.STATUS_PENDING);
});

test("注册表 batch 定版字段与实算一致（数据改了就得同步改定版数字）", () => {
  assert.ok(REG.batch, "根级 batch 字段缺失");
  const b = registry.batchOf(REG);
  assert.equal(REG.batch.v4, b.v4);
  assert.equal(REG.batch.v6, b.v6);
  assert.equal(REG.batch.total, b.total);
  assert.equal(REG.batch.total, REG.batch.v4 + REG.batch.v6);
  assert.equal(REG.batch.id, "2026-12-13-136", "批次 id 记的是定版 136 条这件事，不随待测余量改");
});

test("隔离池条目：只有 pending-line-test 在待测批次里，in-formal-pool / blocked 都被排除", () => {
  const b = registry.batchOf(REG);
  for (const g of REG.isolated) {
    const pending = g.items.filter((x) => x.status === registry.STATUS_PENDING).length;
    const inPool = g.items.filter((x) => x.status === registry.STATUS_IN_FORMAL_POOL).length;
    const blocked = g.items.filter((x) => x.status === registry.STATUS_BLOCKED).length;
    const row = b.groups.find((x) => x.id === g.id);
    assert.equal(row.pending, pending, g.id + " 待测数");
    assert.equal(row.inFormalPool, inPool, g.id + " 已在正式池数");
    assert.equal(row.blocked, blocked, g.id + " blocked 数");
    const passed = g.items.filter((x) => x.status === registry.STATUS_MEASURED_PASS).length;
    const failed = g.items.filter((x) => x.status === registry.STATUS_MEASURED_FAIL).length;
    assert.equal(pending + inPool + blocked + passed + failed, g.items.length, g.id + " 状态计数必须覆盖全部条目");
  }
  assert.equal(REG.isolated.find((g) => g.id === "luckyops").items
    .filter((x) => x.status === registry.STATUS_IN_FORMAL_POOL).length, 37, "luckyops 37 条已在正式池");
});

test("验纯失败：4 条 104.29.* 标 blocked / purity-failed，且与验纯 FAIL 清单完全对上", () => {
  const l0922 = REG.isolated.find((g) => g.id === "linux0922");
  const blocked = l0922.items.filter((x) => x.status === registry.STATUS_BLOCKED);
  assert.deepEqual(blocked.map((x) => x.ip).sort(), PUIRTY_FAILS.slice().sort());
  blocked.forEach((x) => assert.equal(x.blockedReason, "purity-failed", x.ip + " 缺 blockedReason"));
  const r = registry.purityCheck(REG);
  const fails = r.rows.filter((x) => !x.pass);
  assert.deepEqual(fails.map((x) => x.ip).sort(), PUIRTY_FAILS.slice().sort());
  fails.forEach((x) => assert.equal(x.status, registry.STATUS_BLOCKED, x.ip + " 验纯失败却没封禁"));
  assert.equal(r.summary.total, 155);
  assert.equal(r.summary.passed, 151);
});

test("准入门：blocked 与 in-formal-pool 都不得进正式池，理由写清", () => {
  const blockedItem = REG.isolated.find((g) => g.id === "linux0922").items
    .find((x) => x.status === registry.STATUS_BLOCKED);
  const a1 = registry.admissionOf(blockedItem, REG);
  assert.equal(a1.admit, false);
  assert.ok(/已封禁（purity-failed）/.test(a1.reason), a1.reason);
  assert.ok(/不回待测清单/.test(a1.reason), a1.reason);

  const inPoolItem = REG.isolated.find((g) => g.id === "luckyops").items
    .find((x) => x.status === registry.STATUS_IN_FORMAL_POOL) || { ip: "172.64.229.199", status: registry.STATUS_IN_FORMAL_POOL };
  const a2 = registry.admissionOf(inPoolItem, REG);
  assert.equal(a2.admit, false);
  assert.ok(/已在正式池/.test(a2.reason), a2.reason);

  /* 即使上游把它标成 measured-pass，封禁仍然优先（先封禁、再谈实测） */
  const a3 = registry.admissionOf({ ip: blockedItem.ip, status: registry.STATUS_MEASURED_PASS }, REG);
  assert.equal(a3.admit, false);
});

test("上游同步：blocked / in-formal-pool / measured-pass 都是粘性状态，不会被拉回 pending", () => {
  const ip = "104.29.111.26";
  const r1 = registry.syncStatusOf({ ip, status: registry.STATUS_BLOCKED }, { ip, status: registry.STATUS_PENDING }, REG);
  assert.equal(r1.status, registry.STATUS_BLOCKED);
  assert.equal(r1.changed, false);

  const ip2 = "172.64.229.199";
  const r2 = registry.syncStatusOf({ ip: ip2, status: registry.STATUS_IN_FORMAL_POOL }, { ip: ip2, status: registry.STATUS_PENDING }, REG);
  assert.equal(r2.status, registry.STATUS_IN_FORMAL_POOL);

  const r3 = registry.syncStatusOf({ ip: "172.64.229.87", status: registry.STATUS_MEASURED_PASS }, { ip: "172.64.229.87", status: registry.STATUS_PENDING }, REG);
  assert.equal(r3.status, registry.STATUS_MEASURED_PASS);

  /* 新条目：段内的进 pending，段外的直接 blocked */
  const r4 = registry.syncStatusOf(null, { ip: "104.18.46.111", status: registry.STATUS_PENDING }, REG);
  assert.equal(r4.status, registry.STATUS_PENDING);
  const r5 = registry.syncStatusOf(null, { ip: "8.8.8.8", status: registry.STATUS_PENDING }, REG);
  assert.equal(r5.status, registry.STATUS_BLOCKED);
});

test("合并一次上游同步：封禁不复活、已在池不重复、新 IP 才进待测", () => {
  const l0922 = REG.isolated.find((g) => g.id === "linux0922");
  const upstream = [
    { ip: "104.29.111.26", port: 443 },            // 已封禁，上游又发一次
    { ip: "104.29.111.26", port: 443 },            // 上游列表里重复同一行
    { ip: "162.159.160.132", port: 443 },          // 已实测通过（2026-12-14），粘性保持
    { ip: "104.18.46.111", port: 443 },            // 真新增
  ];
  const merged = registry.mergeSync(l0922.items, upstream, REG);
  assert.equal(merged.filter((x) => x.ip === "104.29.111.26").length, 1, "同一 IP 不能重复登记");
  const blocked = merged.find((x) => x.ip === "104.29.111.26");
  assert.equal(blocked.status, registry.STATUS_BLOCKED, "同步不得把封禁的 IP 拉回 pending");
  assert.equal(merged.find((x) => x.ip === "162.159.160.132").status, registry.STATUS_MEASURED_PASS,
    "已实测通过的条目，上游再发也不得拉回 pending");
  assert.equal(merged.find((x) => x.ip === "104.18.46.111").status, registry.STATUS_PENDING);
  assert.equal(merged.filter((x) => x.status === registry.STATUS_BLOCKED).length, 4, "原有 4 条封禁不受影响");
});

test("luckyops 拆分与 ducky 去重清单逐条一致（37 已在池 / 22 真新增）", () => {
  const g = REG.isolated.find((x) => x.id === "luckyops");
  const inPool = g.items.filter((x) => x.status === registry.STATUS_IN_FORMAL_POOL).map((x) => x.ip).sort();
  const pending = g.items.filter((x) => x.status === registry.STATUS_PENDING).map((x) => x.ip).sort();
  const passed = g.items.filter((x) => x.status === registry.STATUS_MEASURED_PASS).map((x) => x.ip).sort();
  assert.equal(DUCKY_IN_POOL.length, 37);
  assert.equal(DUCKY_NEW.length, 22);
  assert.deepEqual(inPool, DUCKY_IN_POOL.slice().sort());
  assert.deepEqual(pending.concat(passed).sort(), DUCKY_NEW.slice().sort(),
    "真新增 22 条 = 3 条实测通过（2026-12-14 分档入池）+ 19 条待测");
  assert.deepEqual(inPool.concat(pending, passed).sort(), g.items.map((x) => x.ip).sort(), "三组必须刚好覆盖 59 条");
  /* 另外两组：与池零重合，没有任何 in-formal-pool */
  assert.equal(REG.isolated.find((x) => x.id === "linux0922").items
    .filter((x) => x.status === registry.STATUS_IN_FORMAL_POOL).length, 0);
  assert.equal(REG.isolated.find((x) => x.id === "mystvbox-vipmc838").items
    .filter((x) => x.status === registry.STATUS_IN_FORMAL_POOL).length, 0);
});

test("去重清单复验：--hits --check 对提交里的注册表返回 CHECK OK", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-hits-"));
  const hits = path.join(dir, "hits.txt");
  fs.writeFileSync(hits, DUCKY_IN_POOL.join("\n") + "\n", "utf8");
  const c = run(["--hits", "--pool", hits, "--pool-count", "14033", "--check"]);
  assert.equal(c.status, 0, c.stdout + c.stderr);
  assert.ok(/CHECK OK/.test(c.stdout), c.stdout);
});

/* ================= 去重 CLI（ci/isolated-dedupe.mjs） ================= */

function tmpCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yx-dedupe-"));
  const reg = path.join(dir, "registry.json");
  /* 从一份“未去重”的副本开始：luckyops 全部 pending，才看得出 --write 真的动了数据 */
  const raw = JSON.parse(JSON.stringify(RAW));
  /* 仓库里的注册表已带结论（37 条 in-formal-pool、53 条 measured-pass）；去重测的是
     「还没去重、还没实测的副本」会发生什么，所以这两类先回到 pending；
     blocked（验纯失败）是数据本身的结论，保持不动。 */
  for (const g of raw.isolated) {
    for (const it of g.items) {
      if (it.status === registry.STATUS_BLOCKED) continue;
      it.status = registry.STATUS_PENDING;
      delete it.poolNote;
    }
    for (const it of g.itemsV6 || []) {
      if (!it || typeof it !== "object" || it.status === registry.STATUS_BLOCKED) continue;
      it.status = registry.STATUS_PENDING;
      delete it.poolNote;
    }
  }
  delete raw.formalPool;
  raw.batch = { id: "tmp", at: "", note: "", v4: 151, v6: 22, total: 173 };
  fs.writeFileSync(reg, JSON.stringify(raw, null, 2) + "\n", "utf8");
  const pool = path.join(dir, "pool.txt");
  fs.writeFileSync(pool, DUCKY_IN_POOL.join("\n") + "\n", "utf8");
  return { dir, reg, pool };
}

function run(args) {
  return spawnSync(process.execPath, [path.join(REPO, "ci", "isolated-dedupe.mjs")].concat(args), {
    encoding: "utf8",
    cwd: REPO,
  });
}

test("去重 CLI：按正式池把 luckyops 拆成 37 已在池 + 22 新增，blocked 不被覆盖", () => {
  const { reg, pool } = tmpCopy();
  const w = run(["--hits", "--pool", pool, "--pool-count", "14033", "--write", "--registry", reg, "--label", "测试池"]);
  assert.equal(w.status, 0, w.stderr || w.stdout);
  const after = registry.normalizeRegistry(JSON.parse(fs.readFileSync(reg, "utf8")));
  const lucky = after.isolated.find((g) => g.id === "luckyops");
  assert.equal(lucky.items.filter((x) => x.status === registry.STATUS_IN_FORMAL_POOL).length, 37);
  assert.equal(lucky.items.filter((x) => x.status === registry.STATUS_PENDING).length, 22);
  assert.equal(after.formalPool.count, 14033);
  /* linux0922 的 4 条封禁在池文件里没出现，保持 blocked；即使出现也不得被改成别的状态 */
  const l0922 = after.isolated.find((g) => g.id === "linux0922");
  assert.equal(l0922.items.filter((x) => x.status === registry.STATUS_BLOCKED).length, 4);
  const b = registry.batchOf(after);
  assert.equal(b.v4, 11 + 22 + 81);
  assert.equal(b.total, 136);

  /* --check：同一份池再跑一次，必须一致 */
  const c1 = run(["--hits", "--pool", pool, "--check", "--registry", reg]);
  assert.equal(c1.status, 0, c1.stdout + c1.stderr);
  assert.ok(/CHECK OK/.test(c1.stdout));

  /* 换一份不含任何 IP 的池 → 标记对不上，退出码 1 */
  const empty = path.join(path.dirname(pool), "empty.txt");
  fs.writeFileSync(empty, "8.8.8.8\n", "utf8");
  const c2 = run(["--hits", "--pool", empty, "--check", "--registry", reg]);
  assert.equal(c2.status, 1);
  assert.ok(/CHECK 不一致/.test(c2.stdout));
});

test("去重 CLI：报告只数 v4，输出分组与真新增数（不写回）", () => {
  const { reg, pool } = tmpCopy();
  const out = execFileSync(process.execPath, [path.join(REPO, "ci", "isolated-dedupe.mjs"), "--hits", "--pool", pool, "--registry", reg], { encoding: "utf8", cwd: REPO });
  assert.ok(/luckyops：59 条 → 已在正式池 37 \/ 真新增 22/.test(out), out);
  assert.ok(/linux0922：15 条 → 已在正式池 0 \/ 真新增 11 \/ blocked 4/.test(out), out);
  assert.ok(/去重后待测批次：v4 114 条/.test(out), out);
  /* 报告模式不改注册表 */
  assert.equal(fs.readFileSync(reg, "utf8"), fs.readFileSync(reg, "utf8"));
  assert.equal(JSON.parse(fs.readFileSync(reg, "utf8")).formalPool, undefined);
});
