/**
 * test/netroute.test.js — 桌面版原生「去程路由追踪」（node:test，全离线）
 *
 * 覆盖两件事：
 *   ① 输出解析：nexttrace（--json / --json 的 NDJSON / --raw 管道格式）、
 *      Windows tracert、macOS/Linux traceroute —— 都是纯函数，喂固定文本；
 *   ② 三网精品 ASN / 网段判定：59.43（CN2）、AS4809、AS9929、AS58807、
 *      210.51 与 218.105（CUII）、202.97（163）、219.158（169）。
 *      223.120.* 自 1.3.7 起冻结网段映射（CMI/CMIN2 共用，只认实查 ASN）。
 * traceRoute 的命令执行与在线查询全部注入假实现，不发任何真实请求。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const nr = require("../netroute");

/* ================= ① 解析：nexttrace --json ================= */

/* nexttrace --json 的字段名是 Go 默认序列化名：Hops 是「每跳的多次尝试」的二维数组，
   Address.IP 是地址，RTT 是 time.Duration（纳秒），Geo.asnumber 是 "ASxxxx"。 */
const NEXTTRACE_JSON = JSON.stringify({
  Hops: [
    [
      { Success: true, Address: { IP: "192.168.1.1", Zone: "" }, Hostname: "", TTL: 1, RTT: 1234567, Geo: null },
      { Success: true, Address: { IP: "192.168.1.1", Zone: "" }, Hostname: "", TTL: 1, RTT: 987654, Geo: null },
    ],
    [{ Success: false, Address: null, Hostname: "", TTL: 2, RTT: 0, Error: "timeout" }],
    [{ Success: true, Address: { IP: "59.43.186.1", Zone: "" }, Hostname: "", TTL: 3, RTT: 31500000, Geo: { asnumber: "AS4809", owner: "Chinatelecom Next Carrying Network" } }],
    [{ Success: true, Address: { IP: "1.1.1.1", Zone: "" }, Hostname: "one.one.one.one", TTL: 4, RTT: 40200000, Geo: { asnumber: "AS13335", owner: "Cloudflare" } }],
  ],
  TraceMapUrl: "",
});

test("parseNexttrace: --json 单文档——取每跳第一次成功应答、纳秒转毫秒、Geo 里带出 ASN", () => {
  const hops = nr.parseNexttrace(NEXTTRACE_JSON);
  assert.equal(hops.length, 4);
  assert.equal(hops[0].idx, 1);
  assert.equal(hops[0].ip, "192.168.1.1");
  assert.equal(hops[0].ms, 1.23); /* 1234567ns → 1.23ms（取第一次应答，不是最小）*/
  assert.equal(hops[1].idx, 2);
  assert.equal(hops[1].ip, null);
  assert.equal(hops[1].timeout, true);
  assert.equal(hops[2].ip, "59.43.186.1");
  assert.equal(hops[2].ms, 31.5);
  assert.equal(hops[2].lookup.asn, 4809);
  assert.match(hops[2].lookup.org, /Next Carrying/);
  assert.equal(hops[3].hostname, "one.one.one.one");
});

test("parseNexttrace: JSON 前后混了进度行/横幅也能解析（截取首个 { 到末个 }）", () => {
  const noisy = "NextTrace v1.3.7\n\n" + NEXTTRACE_JSON + "\n\nTrace complete.\n";
  const hops = nr.parseNexttrace(noisy);
  assert.equal(hops.length, 4);
  assert.equal(hops[2].ip, "59.43.186.1");
});

test("parseNexttrace: 非 JSON 垃圾输入返回空数组（调用方据此回退系统 traceroute）", () => {
  assert.deepEqual(nr.parseNexttrace("whatever\nnot a trace\n"), []);
  assert.deepEqual(nr.parseNexttrace(""), []);
  assert.deepEqual(nr.parseNexttrace(null), []);
});

test("parseNexttrace: --raw 管道格式 ttl|ip|ptr|rtt|asn|… 也能解析", () => {
  const raw = [
    "1|192.168.1.1||1.23|0|CN|||",
    "2|*||0|0||",
    "3|210.51.8.9|a.example|28.40|9929|CN|Beijing|Beijing|Beijing|China Unicom",
    "4|1.1.1.1||40.20|13335|AU|Queensland|Brisbane|Brisbane|Cloudflare",
  ].join("\n");
  const hops = nr.parseNexttrace(raw);
  assert.equal(hops.length, 3); /* 第 2 行 ip 是 *，跳过 */
  assert.equal(hops[1].ip, "210.51.8.9");
  assert.equal(hops[1].lookup.asn, 9929);
  assert.equal(hops[1].ms, 28.4);
  assert.equal(hops[2].lookup.asn, 13335);
});

test("parseNexttrace: MTR NDJSON（每行一个 probe 事件）也能解析", () => {
  const lines = [
    JSON.stringify({ schema_version: 1, type: "start", seq: 1, target: "1.1.1.1" }),
    JSON.stringify({ schema_version: 1, type: "probe", seq: 2, record: { iteration: 1, ttl: 1, success: true, ip: "192.168.1.1", rtt_ms: 1.1 } }),
    JSON.stringify({ schema_version: 1, type: "probe", seq: 3, record: { iteration: 1, ttl: 2, success: true, ip: "223.120.128.1", rtt_ms: 12.5, asn: "AS58807", owner: "China Mobile" } }),
    JSON.stringify({ schema_version: 1, type: "end", seq: 4, end_reason: "completed" }),
  ].join("\n");
  const hops = nr.parseNexttrace(lines);
  assert.equal(hops.length, 2);
  assert.equal(hops[1].ip, "223.120.128.1");
  assert.equal(hops[1].lookup.asn, 58807);
  assert.equal(hops[1].ms, 12.5);
});

/* ================= ① 解析：Windows tracert / unix traceroute ================= */

const TRACERT_CN = [
  "通过最多 30 个跃点跟踪",
  "到 1.1.1.1 的路由:",
  "",
  "  1     1 ms     1 ms     1 ms  192.168.1.1",
  "  2     *        *        *     请求超时。",
  "  3    12 ms    11 ms    12 ms  100.64.0.1",
  "  4    30 ms    29 ms    31 ms  59.43.182.9",
  "  5    41 ms    40 ms    40 ms  1.1.1.1",
  "",
  "跟踪完成。",
].join("\r\n");

test("parseHopLines: Windows tracert 中文输出——超时跳保留为空档，不吞掉", () => {
  const hops = nr.parseHopLines(TRACERT_CN);
  assert.equal(hops.length, 5);
  assert.deepEqual(hops.map((h) => h.idx), [1, 2, 3, 4, 5]);
  assert.equal(hops[0].ip, "192.168.1.1");
  assert.equal(hops[1].ip, null);
  assert.equal(hops[1].timeout, true);
  assert.equal(hops[2].ip, "100.64.0.1");
  assert.equal(hops[3].ip, "59.43.182.9");
  assert.equal(hops[3].ms, 29); /* 三个 RTT 取最小 */
});

const TRACEROUTE_UNIX = [
  "traceroute to 1.1.1.1 (1.1.1.1), 18 hops max, 60 byte packets",
  " 1  192.168.1.1  1.123 ms  1.045 ms  1.002 ms",
  " 2  * * *",
  " 3  210.51.8.9  28.40 ms  28.10 ms  27.90 ms",
  " 4  1.1.1.1  40.00 ms  39.80 ms  39.70 ms",
].join("\n");

test("parseHopLines: unix traceroute -n 输出——表头不算跳，* * * 记为超时", () => {
  const hops = nr.parseHopLines(TRACEROUTE_UNIX);
  assert.equal(hops.length, 4);
  assert.equal(hops[0].ip, "192.168.1.1");
  assert.equal(hops[0].ms, 1.002);
  assert.equal(hops[1].timeout, true);
  assert.equal(hops[2].ip, "210.51.8.9");
});

test("parseHopLines: 同一序号多路径只留第一个有 IP 的，且按序号排序", () => {
  const text = [
    " 2  10.0.0.2  5.0 ms",
    " 1  10.0.0.1  1.0 ms",
    " 2  10.0.0.3  6.0 ms",
  ].join("\n");
  const hops = nr.parseHopLines(text);
  assert.deepEqual(hops.map((h) => h.idx), [1, 2]);
  assert.equal(hops[1].ip, "10.0.0.2");
});

test("parseHopLines: 空输入/垃圾输入返回空数组", () => {
  assert.deepEqual(nr.parseHopLines(""), []);
  assert.deepEqual(nr.parseHopLines("hello\nworld"), []);
  assert.deepEqual(nr.parseHopLines(null), []);
});

/* ================= ② 三网精品 ASN / 网段判定 ================= */

test("classifyHop: AS4809 / AS9929 / AS58807 分别是电信 / 联通 / 移动精品", () => {
  for (const [asn, carrier, label] of [[4809, "ct", "CN2"], [9929, "cu", "CUII"], [58807, "cm", "CMIN2"], [10099, "cu", "CUG"]]) {
    const c = nr.classifyHop("8.8.8.8", { asn });
    assert.ok(c, "AS" + asn + " 应能判定");
    assert.equal(c.carrier, carrier);
    assert.equal(c.tier, "premium");
    assert.equal(c.label, label);
    assert.equal(c.source, "asn");
  }
});

test("classifyHop: AS9808 是国内骨干 CMNET，不是国际出口 CMI；AS58453 仍是 CMI", () => {
  /* 2026-12-05 评审纠偏：AS9808 = 中国移动国内骨干 CMNET；AS58453 / AS56040 = 国际出口 CMI；
     AS58807 = CMIN2（精品）。 */
  const domestic = nr.classifyHop("8.8.8.8", { asn: 9808 });
  assert.equal(domestic.carrier, "cm");
  assert.equal(domestic.tier, "backbone");
  assert.equal(domestic.label, "CMNET");
  assert.equal(nr.classifyHop("8.8.8.8", { asn: 58453 }).label, "CMI");
  assert.equal(nr.classifyHop("8.8.8.8", { asn: 56040 }).label, "CMI");
  assert.equal(nr.classifyHop("8.8.8.8", { asn: 58807 }).label, "CMIN2");
});

test("classifyHop: 59.43.* 没有 ASN 也认成电信 CN2；59.43.18x 不再硬标 CN2 GIA", () => {
  /* 2026-12-05 评审：仅凭 59.43.18x/19x 网段没有充分依据分 GT/GIA，统一保守标 CN2，
     与界面说明「仅凭 AS4809/网段不硬拆 GT/GIA」一致 */
  const gia = nr.classifyHop("59.43.186.1", null);
  assert.equal(gia.carrier, "ct");
  assert.equal(gia.tier, "premium");
  assert.equal(gia.label, "CN2");
  assert.equal(gia.source, "segment");
  const gt = nr.classifyHop("59.43.80.1", null);
  assert.equal(gt.label, "CN2");
  assert.equal(gt.tier, "premium");
});

test("classifyHop: 210.51.* 与 218.105.* 是联通 CUII；223.120.* 不再按网段标 CMIN2（1.3.7 冻结）", () => {
  assert.deepEqual(
    [nr.classifyHop("210.51.1.1", null).label, nr.classifyHop("218.105.1.1", null).label],
    ["CUII", "CUII"]
  );
  for (const ip of ["210.51.1.1", "218.105.1.1"]) {
    assert.equal(nr.classifyHop(ip, null).tier, "premium", ip + " 应为精品段");
  }
  /* 223.120.0.0/16 是 CMI（AS58453）的大段，和 CMIN2 共用；只凭前缀分不出来，
     所以没有 ASN 时不给标签，实查 ASN 才判（AS58807=CMIN2 / AS58453=CMI）。 */
  assert.equal(nr.classifyHop("223.120.128.1", null), null);
  assert.equal(nr.classifyHop("223.120.128.1", { asn: 58807 }).label, "CMIN2");
  assert.equal(nr.classifyHop("223.120.128.1", { asn: 58453 }).label, "CMI");
});

test("classifyHop: AS23764 是 CTGNet 国际骨干，不是国内普通段（1.3.8 纠偏）", () => {
  const byAsn = nr.classifyHop("203.0.113.7", { asn: 23764 });
  assert.equal(byAsn.carrier, "ct");
  assert.equal(byAsn.label, "CTGNet（国际骨干）");
  assert.notEqual(byAsn.tier, "backbone", "不能再标成国内骨干");
  assert.notEqual(byAsn.tier, "premium", "CTGNet 不是 CN2/CUII/CMIN2，不能算精品命中");
  assert.equal(byAsn.source, "asn");

  /* 在线查询只给 org 时也要认出来：China Telecom Global 不能落到下面的 163 规则 */
  const byOrg = nr.classifyHop("203.0.113.8", { asn: null, org: "China Telecom Global Limited" });
  assert.equal(byOrg.label, "CTGNet（国际骨干）");
  assert.equal(byOrg.source, "org");

  /* 不带 Global 的普通电信 org 仍按国内 163 */
  const domestic = nr.classifyHop("203.0.113.9", { asn: null, org: "CHINANET CHINA TELECOM" });
  assert.equal(domestic.label, "163");
  assert.equal(domestic.tier, "backbone");

  /* 代码里的国内段 label 列表不得再包含 CTG */
  const src = fs.readFileSync(path.join(__dirname, "..", "netroute.js"), "utf8");
  assert.ok(!/DOMESTIC_BACKBONE_LABELS = \[[^\]]*"CTG"/.test(src), "CTG 不能留在国内骨干列表里");
});

test("rule C: CTGNet（AS23764）本身可以作为出境跳，不被当国内段跳过", () => {
  const hop = (idx, ip, extra) => Object.assign({ idx, ip, private: false, ms: 10, timeout: false, asn: null, tier: null, label: "", carrier: null }, extra || {});
  const rc = nr.evaluateRuleC([
    hop(1, "192.168.1.1", { private: true }),
    hop(2, "202.97.1.1", { carrier: "ct", tier: "backbone", label: "163" }),
    hop(3, "203.0.113.7", { carrier: "ct", tier: "other", label: "CTGNet（国际骨干）", asn: 23764 }),
    hop(4, "59.43.16.166", { carrier: "ct", tier: "premium", label: "CN2" }),
    hop(5, "59.43.182.73", { carrier: "ct", tier: "premium", label: "CN2" }),
    hop(6, "1.2.3.4", { tier: "other", label: "AS15830", asn: 15830 }),
  ]);
  assert.equal(rc.exitHop, 3, "出境跳应是 CTGNet 那一跳，不是跳到 CN2 才发现");
  assert.equal(rc.hit, true);
  assert.equal(rc.confidence, "high");
  assert.equal(rc.consecutive, 2);

  /* 只有 CTGNet、后面没有精品段：不算命中，但也不该说「整条路径都是国内普通」 */
  const noHit = nr.evaluateRuleC([
    hop(1, "202.97.1.1", { carrier: "ct", tier: "backbone", label: "163" }),
    hop(2, "203.0.113.7", { carrier: "ct", tier: "other", label: "CTGNet（国际骨干）", asn: 23764 }),
    hop(3, "104.16.0.1", { tier: "cdn", label: "Cloudflare" }),
  ]);
  assert.equal(noHit.exitHop, 2);
  assert.equal(noHit.hit, false);
  assert.ok(!noHit.reasons.join("").includes("没找到出境跳"));
});

test("classifyHop: 普通骨干段不算精品——202.97=163、219.158=169、221.183=CMNET", () => {
  assert.equal(nr.classifyHop("202.97.1.1", null).label, "163");
  assert.equal(nr.classifyHop("219.158.1.1", null).label, "169");
  assert.equal(nr.classifyHop("221.183.1.1", null).label, "CMNET");
  for (const ip of ["202.97.1.1", "219.158.1.1", "221.183.1.1"]) {
    assert.equal(nr.classifyHop(ip, null).tier, "backbone", ip + " 应为骨干段");
  }
});

test("classifyHop: 网段优先于在线查询给错的 ASN（59.43 报成 0 时仍判 CN2）", () => {
  const c = nr.classifyHop("59.43.186.1", { asn: 0, org: "Chinatelecom Next Carrying Network backbone", isp: "" });
  assert.equal(c.label, "CN2");
  assert.equal(c.tier, "premium");
});

test("classifyHop: 只有 org 文本时按关键词判（asn 给 0 的 CN2 常见情况）", () => {
  const cn2 = nr.classifyHop("203.0.113.9", { asn: null, org: "Chinatelecom Next Carrying Network backbone" });
  assert.equal(cn2.tier, "premium");
  assert.equal(cn2.source, "org");
  const unicom = nr.classifyHop("203.0.113.10", { asn: null, org: "Backbone of China Unicom" });
  assert.equal(unicom.carrier, "cu");
  assert.equal(unicom.tier, "backbone");
});

test("classifyHop: 不在三网表里的 ASN 如实标 AS 号，不硬套运营商", () => {
  const c = nr.classifyHop("180.189.1.1", { asn: 15830 });
  assert.equal(c.carrier, null);
  assert.equal(c.tier, "other");
  assert.equal(c.label, "AS15830");
});

test("classifyHop: Cloudflare 自己单独一类，不当精品也不当骨干", () => {
  const c = nr.classifyHop("1.1.1.1", { asn: 13335 });
  assert.equal(c.tier, "cdn");
  assert.equal(c.label, "Cloudflare");
});

test("isPrivateIp: 内网 / 回环 / CGNAT 不查 ASN；公网不算私网", () => {
  for (const ip of ["192.168.1.1", "10.1.2.3", "172.20.0.1", "127.0.0.1", "100.64.0.1", "169.254.1.1"]) {
    assert.equal(nr.isPrivateIp(ip), true, ip + " 应为私网/保留地址");
  }
  for (const ip of ["59.43.186.1", "1.1.1.1", "223.120.128.1"]) {
    assert.equal(nr.isPrivateIp(ip), false, ip + " 应为公网地址");
  }
});

test("summarizeRoute: 同一运营商只报一次，优先更具体的 CMIN2；空路径如实说没命中", () => {
  const hits = nr.summarizeRoute([
    { ip: "223.120.1.1", tier: "premium", carrier: "cm", label: "CMIN2" },
    { ip: "223.120.2.1", tier: "premium", carrier: "cm", label: "CMIN2" },
    { ip: "202.97.1.1", tier: "backbone", carrier: "ct", label: "163" },
  ]);
  assert.equal(hits.premium.length, 1);
  assert.equal(hits.premium[0].label, "CMIN2");
  assert.deepEqual(hits.carriers, ["cm"]);
  const none = nr.summarizeRoute([{ ip: "202.97.1.1", tier: "backbone", carrier: "ct", label: "163" }]);
  assert.equal(none.premium.length, 0);
  assert.match(none.text, /去程未见三网精品段/);
});

/* ================= traceRoute：注入假命令与假查询（不联网） ================= */

function makeDeps(overrides) {
  const o = overrides || {};
  const calls = { run: [], lookups: [] };
  const deps = {
    platform: o.platform || "linux",
    hasNexttrace: o.hasNexttrace === undefined ? false : o.hasNexttrace,
    /* 记录每次真实调用，再交给用例自己的假实现 */
    runCommand: async (cmd, args) => {
      calls.run.push({ cmd, args });
      if (o.runCommand) return o.runCommand(cmd, args);
      return { ok: true, code: 0, error: null, stdout: TRACEROUTE_UNIX, stderr: "" };
    },
    lookupAsn: async (ip) => {
      calls.lookups.push(ip);
      if (o.lookupAsn) return o.lookupAsn(ip);
      return null;
    },
  };
  return { deps, calls };
}

test("traceRoute: 没装 nexttrace 时用 traceroute -n -w 1 -q 1 -m 18，并标 forward:true", async () => {
  const { deps, calls } = makeDeps();
  const r = await nr.traceRoute("1.1.1.1", {}, deps);
  assert.equal(r.ok, true);
  assert.equal(r.method, "traceroute");
  assert.equal(r.forward, true);
  assert.equal(calls.run[0].cmd, "traceroute");
  assert.deepEqual(calls.run[0].args, ["-n", "-w", "1", "-q", "1", "-m", "18", "1.1.1.1"]);
  /* 私网跳与已知网段跳都不发查询；只有 1.1.1.1 这种既非私网、又没网段规则的才查 */
  assert.equal(calls.lookups.includes("192.168.1.1"), false);
  assert.equal(calls.lookups.includes("210.51.8.9"), false);
  assert.deepEqual(calls.lookups, ["1.1.1.1"]);
  const hops = r.hops;
  assert.equal(hops[2].ip, "210.51.8.9");
  assert.equal(hops[2].tier, "premium"); /* 210.51 靠网段判定，不需要联网 */
  assert.equal(hops[2].label, "CUII");
  assert.equal(hops[0].private, true);
});

test("traceRoute: Windows 没装 nexttrace 时用 tracert -d -w 800 -h 18", async () => {
  const { deps, calls } = makeDeps({
    platform: "win32",
    runCommand: async () => ({ ok: true, code: 0, error: null, stdout: TRACERT_CN, stderr: "" }),
  });
  const r = await nr.traceRoute("1.1.1.1", {}, deps);
  assert.equal(r.ok, true);
  assert.equal(r.method, "tracert");
  assert.equal(calls.run[0].cmd, "tracert");
  assert.deepEqual(calls.run[0].args, ["-d", "-w", "800", "-h", "18", "1.1.1.1"]);
  assert.equal(r.hops[3].ip, "59.43.182.9");
  assert.equal(r.hops[3].label, "CN2");
});

test("traceRoute: 有 nexttrace 时优先它（--json -m 18），并读每跳自带 ASN", async () => {
  const { deps, calls } = makeDeps({
    hasNexttrace: { bin: "/usr/local/bin/nexttrace" },
    runCommand: async () => ({ ok: true, code: 0, error: null, stdout: NEXTTRACE_JSON, stderr: "" }),
  });
  const r = await nr.traceRoute("1.1.1.1", {}, deps);
  assert.equal(r.ok, true);
  assert.equal(r.method, "nexttrace");
  assert.equal(calls.run[0].cmd, "/usr/local/bin/nexttrace");
  assert.deepEqual(calls.run[0].args, ["--json", "-m", "18", "1.1.1.1"]);
  assert.equal(r.hops[2].asn, 4809);
  assert.equal(r.hops[2].label, "CN2");
  assert.equal(r.hops[3].tier, "cdn");
  assert.deepEqual(calls.lookups, []); /* nexttrace 自带 ASN，不再在线查 */
});

test("traceRoute: nexttrace 输出解析不了时回退系统 traceroute，并标 degraded", async () => {
  const { deps } = makeDeps({
    hasNexttrace: { bin: "nexttrace" },
    runCommand: async (cmd) => {
      if (cmd === "nexttrace") return { ok: true, code: 0, error: null, stdout: "garbage", stderr: "" };
      return { ok: true, code: 0, error: null, stdout: TRACEROUTE_UNIX, stderr: "" };
    },
  });
  const r = await nr.traceRoute("1.1.1.1", {}, deps);
  assert.equal(r.ok, true);
  assert.equal(r.method, "traceroute");
  assert.match(r.degraded, /nexttrace/);
  assert.equal(r.hops.length, 4);
});

test("traceRoute: 在线查询补 ASN——查到的 AS58807 判移动精品", async () => {
  const { deps, calls } = makeDeps({
    lookupAsn: async (ip) => (ip === "1.1.1.1" ? { asn: 58807, org: "China Mobile", isp: "" } : null),
  });
  const r = await nr.traceRoute("1.1.1.1", {}, deps);
  assert.ok(calls.lookups.includes("1.1.1.1"));
  const last = r.hops[r.hops.length - 1];
  assert.equal(last.asn, 58807);
  assert.equal(last.tier, "premium");
  assert.equal(last.label, "CMIN2");
});

test("traceRoute: 查询超预算就停，剩下的跳标 lookupSkipped，不卡住整次追踪", async () => {
  const manyHops = Array.from({ length: 6 }, (_, i) => ` ${i + 1}  8.8.${i + 1}.1  ${i + 1}.0 ms`).join("\n");
  const { deps } = makeDeps({
    runCommand: async () => ({ ok: true, code: 0, error: null, stdout: manyHops, stderr: "" }),
    lookupAsn: async () => {
      await new Promise((r2) => setTimeout(r2, 700)); /* 每个查询都很慢（预算下限是 500ms） */
      return { asn: null, org: "", isp: "" };
    },
  });
  const r = await nr.traceRoute("1.1.1.1", { lookupBudgetMs: 500 }, deps);
  assert.equal(r.ok, true);
  assert.ok(r.lookupSkipped > 0, "超预算后应有跳被标成未判定");
});

test("traceRoute: 目标不合法直接拒绝，不执行任何命令", async () => {
  const { deps, calls } = makeDeps();
  for (const bad of ["", null, "1.1.1.1; rm -rf /", "$(whoami)", "a..b", "1.2.3.4 && ls"]) {
    const r = await nr.traceRoute(bad, {}, deps);
    assert.equal(r.ok, false);
    assert.equal(r.error, "bad-target");
  }
  assert.equal(calls.run.length, 0);
});

test("traceRoute: 命令失败且没有任何输出时返回 trace-failed（与“输出为空”分开）", async () => {
  const { deps } = makeDeps({
    runCommand: async () => ({ ok: false, code: 1, error: 1, stdout: "", stderr: "traceroute: permission denied" }),
  });
  const r = await nr.traceRoute("1.1.1.1", {}, deps);
  assert.equal(r.ok, false);
  assert.equal(r.error, "trace-failed");
  assert.match(r.detail, /permission denied/);
});

test("traceRoute: lookup:false 时完全不发在线查询（离线可用）", async () => {
  const { deps, calls } = makeDeps();
  const r = await nr.traceRoute("1.1.1.1", { lookup: false }, deps);
  assert.equal(r.ok, true);
  assert.equal(calls.lookups.length, 0);
  assert.equal(r.hops[1].timeout, true);
});

test("lookupAsn: 主查询 ipwho.is、备援 ipapi.co，全部 HTTPS；不发任何明文 http 请求", async () => {
  nr.resetCaches();
  const urls = [];
  const deps = {
    httpGetText: async (url) => {
      urls.push(url);
      if (url.indexOf("ipwho.is") >= 0) throw new Error("blocked");
      return JSON.stringify({ asn: "AS9808", org: "China Mobile Communications Group", country_code: "CN" });
    },
  };
  const info = await nr.lookupAsn("221.183.1.9", deps);
  assert.equal(info.asn, 9808);
  assert.match(info.org, /China Mobile/);
  assert.equal(urls.length, 2);
  for (const u of urls) assert.equal(new URL(u).protocol, "https:", u);
  assert.ok(urls[0].indexOf("https://ipwho.is/") === 0, urls[0]);
  assert.ok(urls[1].indexOf("https://ipapi.co/") === 0, urls[1]);
});

test("lookupAsn: 两家都失败时静默返回 null，不抛错", async () => {
  nr.resetCaches();
  const deps = { httpGetText: async () => { throw new Error("offline"); } };
  assert.equal(await nr.lookupAsn("221.183.1.10", deps), null);
});

test("traceRoute: 系统里根本没有 traceroute 时返回 no-route-tool（与 trace-failed 分开）", async () => {
  const { deps } = makeDeps({
    runCommand: async () => ({ ok: false, code: -1, error: "ENOENT", stdout: "", stderr: "" }),
  });
  const r = await nr.traceRoute("1.1.1.1", {}, deps);
  assert.equal(r.ok, false);
  assert.equal(r.error, "no-route-tool");
});
