/**
 * test/v1318-attrib.test.js — 1.3.18 本批交付的验收用例（第一批：离线归属 / 来源注册表 / SNI 探测）
 *
 * 覆盖 ducky 2026-12-13 复核条件里可自动化的部分：
 *   ③ ispip + BGP 起源 ASN 合并为一个模块，但三层证据分开存 / 分开展示；只出起源 ASN，不做逐跳归因；
 *      缓存 schema 带版本号，24h / 7 天回退，多源不同步先到先得，回退不混版本，SHA-256 绑定；
 *   ⑤ 自定义 SNI/Host/path 探测 + CF-Ray 404 只作附加证据，不产出「真 CF」标签；
 *   ⑦ 来源注册表五分类 + 逐条时间戳 + 上游准入门（脚本化验纯清单）；
 *   ⑧ 路由类不做安卓；桌面 netroute 逐跳 ASN + routeTargetHit 优先排序。
 *
 * 全部离线（fetchText 注入 / 本机 TLS 回路不启）。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const attrib = require("../attrib");
const registry = require("../registry");
const probe = require("../probe");
const netroute = require("../netroute");

const REG = registry.normalizeRegistry(
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", "config", "source-registry.json"), "utf8"))
);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yx18-"));
}

/* ================= ① CIDR / 归属匹配 ================= */

test("attrib：CIDR 解析与运营商匹配（具体运营商优先于全国汇总）", () => {
  const ct = attrib.parseCidrText("1.48.0.0/15\n# 注释\n2.2.2.0/24\n");
  assert.equal(ct.entries.length, 2);
  assert.equal(ct.bad, 0);
  const tables = [
    { carrier: "ct", label: "电信", file: "chinatelecom.txt", entries: attrib.parseCidrText("1.48.0.0/15").entries },
    { carrier: "cn", label: "中国大陆", file: "all_cn.txt", entries: attrib.parseCidrText("1.0.0.0/8").entries },
  ];
  assert.deepEqual(attrib.matchCarrier("1.49.1.1", tables), { carrier: "ct", label: "电信", file: "chinatelecom.txt", cidr: "1.48.0.0/15" });
  assert.deepEqual(attrib.matchCarrier("1.2.3.4", tables), { carrier: "cn", label: "中国大陆", file: "all_cn.txt", cidr: "1.0.0.0/8" });
  assert.equal(attrib.matchCarrier("8.8.8.8", tables), null);
  assert.equal(attrib.matchCarrier("not-an-ip", tables), null);
});

test("attrib：BGP 前缀索引最长前缀优先；RIPEstat 与 IPVerse 两种输入都吃", () => {
  const a = attrib.parseRipePrefixes({ data: { prefixes: [{ prefix: "59.43.0.0/16" }, { prefix: "2400:da00::/32" }] } });
  assert.deepEqual(a.map((x) => x.cidr), ["59.43.0.0/16"]);
  const b = attrib.parsePrefixText("# AS4809\n1.71.103.0/24\n59.43.0.0/16\n");
  assert.equal(b.length, 2);
  const index = attrib.buildBgpIndex([
    { asn: 4809, label: "CN2", carrier: "ct", tier: "premium", entries: attrib.parseCidrText("59.43.0.0/16").entries },
    { asn: 4809, label: "CN2", carrier: "ct", tier: "premium", entries: attrib.parseCidrText("59.43.18.0/24").entries },
  ]);
  assert.equal(attrib.originAsnOf("59.43.18.9", index).prefix, "59.43.18.0/24");
  assert.equal(attrib.originAsnOf("59.43.99.9", index).prefix, "59.43.0.0/16");
  assert.equal(attrib.originAsnOf("8.8.8.8", index), null);
});

/* ================= ② 缓存：24h / 7 天 / 版本 / SHA-256 ================= */

function fakeFetcher(map, state) {
  return async (url) => {
    state.calls.push(url);
    const hit = map[url];
    if (hit === undefined || hit === null) throw new Error("http-503");
    if (typeof hit === "function") return hit();
    return hit;
  };
}

function ispipUrls(texts) {
  const m = {};
  for (const f of attrib.ISPIP_FILES) m[attrib.ISPIP_FILES.length ? "https://ispip.clang.cn/" + f.file : ""] = texts[f.file];
  return m;
}

test("attrib：24h 内直接用缓存，不发请求", async () => {
  const dir = tmpDir();
  const state = { calls: [] };
  const texts = { "chinatelecom.txt": "1.48.0.0/15\n", "unicom_cnc.txt": "1.1.0.0/16\n", "cmcc.txt": "2.2.0.0/16\n" };
  const urls = ispipUrls(Object.assign({ "chinabtn.txt": "", "cernet.txt": "", "gwbn.txt": "", "all_cn.txt": "1.0.0.0/8\n" }, texts));
  const fetchText = fakeFetcher(urls, state);
  const now = 1_700_000_000_000;
  const first = await attrib.loadIspip({ cacheDir: dir, fetchText, now: () => now });
  assert.ok(first.ok);
  assert.equal(first.meta.state, "refreshed");
  const callsAfterFirst = state.calls.length;
  assert.ok(callsAfterFirst >= 3);
  const second = await attrib.loadIspip({ cacheDir: dir, fetchText, now: () => now + 3600 * 1000 });
  assert.equal(second.meta.state, "fresh");
  assert.equal(state.calls.length, callsAfterFirst, "24h 内不应再发请求");
  assert.equal(attrib.matchCarrier("1.49.0.1", second.tables).carrier, "ct");
});

test("attrib：刷新失败但未过 7 天 → 用旧表并标 stale；超过 7 天 → 不用旧表", async () => {
  const dir = tmpDir();
  const now = 1_700_000_000_000;
  const urls = ispipUrls({ "chinatelecom.txt": "1.48.0.0/15\n", "unicom_cnc.txt": "1.1.0.0/16\n", "cmcc.txt": "2.2.0.0/16\n", "all_cn.txt": "1.0.0.0/8\n", "chinabtn.txt": "", "cernet.txt": "", "gwbn.txt": "" });
  await attrib.loadIspip({ cacheDir: dir, fetchText: fakeFetcher(urls, { calls: [] }), now: () => now });
  const dead = async () => { throw new Error("http-500"); };
  const stale = await attrib.loadIspip({ cacheDir: dir, fetchText: dead, now: () => now + 2 * 24 * 3600 * 1000 });
  assert.ok(stale.ok);
  assert.equal(stale.meta.state, "stale");
  assert.ok(stale.meta.stale);
  assert.equal(attrib.matchCarrier("1.49.0.1", stale.tables).carrier, "ct");
  const expired = await attrib.loadIspip({ cacheDir: dir, fetchText: dead, now: () => now + 8 * 24 * 3600 * 1000 });
  assert.equal(expired.ok, false);
  assert.equal(expired.meta.state, "expired");
  assert.equal(expired.tables.length, 0);
});

test("attrib：schema 版本对不上的缓存直接丢弃（回退不混版本）", async () => {
  const dir = tmpDir();
  const p = attrib.cachePath("ispip", { cacheDir: dir });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ format: 1, schemaVersion: 999, kind: "ispip", fetchedAt: 1, sources: [], tables: [{ carrier: "ct", entries: [] }] }));
  assert.equal(attrib.loadBgp ? true : false, true);
  const r = await attrib.loadIspip({ cacheDir: dir, fetchText: async () => { throw new Error("x"); }, now: () => 1_700_000_000_000 });
  assert.equal(r.ok, false, "版本不匹配的缓存不能被当成数据");
});

test("attrib：SHA-256 绑定——记录文件哈希，换文件时记 sha256-changed 并更新", async () => {
  const dir = tmpDir();
  const now = 1_700_000_000_000;
  const base = { "chinatelecom.txt": "1.48.0.0/15\n", "unicom_cnc.txt": "1.1.0.0/16\n", "cmcc.txt": "2.2.0.0/16\n", "all_cn.txt": "1.0.0.0/8\n", "chinabtn.txt": "", "cernet.txt": "", "gwbn.txt": "" };
  await attrib.loadIspip({ cacheDir: dir, fetchText: fakeFetcher(ispipUrls(base), { calls: [] }), now: () => now });
  const cached = JSON.parse(fs.readFileSync(attrib.cachePath("ispip", { cacheDir: dir }), "utf8"));
  const ct = cached.sources.find((s) => s.file === "chinatelecom.txt");
  assert.equal(ct.sha256, attrib.sha256("1.48.0.0/15\n"));
  const changed = Object.assign({}, base, { "chinatelecom.txt": "1.48.0.0/15\n1.60.0.0/16\n" });
  const r = await attrib.loadIspip({ cacheDir: dir, fetchText: fakeFetcher(ispipUrls(changed), { calls: [] }), now: () => now + 25 * 3600 * 1000, force: true });
  assert.equal(r.ok, true);
  const ct2 = r.meta.sources.find((s) => s.file === "chinatelecom.txt");
  assert.equal(ct2.note, "sha256-changed");
  assert.equal(ct2.sha256, attrib.sha256("1.48.0.0/15\n1.60.0.0/16\n"));
});

test("attrib：BGP 表只收起源 ASN（不做逐跳归因），单 ASN 失败可回退旧数据", async () => {
  const dir = tmpDir();
  const now = 1_700_000_000_000;
  const ripe = (asn) => JSON.stringify({ data: { prefixes: [{ prefix: asn === 4809 ? "59.43.0.0/16" : "58.0.0.0/8" }] } });
  const state = { calls: [] };
  const urls = {};
  for (const def of attrib.BGP_ASNS) urls[`https://stat.ripe.net/data/announced-prefixes/data.json?resource=AS${def.asn}`] = ripe(def.asn);
  const first = await attrib.loadBgp({ cacheDir: dir, fetchText: fakeFetcher(urls, state), now: () => now });
  assert.ok(first.ok);
  assert.equal(attrib.originAsnOf("59.43.18.1", first.index).asn, 4809);
  const second = await attrib.loadBgp({ cacheDir: dir, fetchText: async () => { throw new Error("down"); }, now: () => now + 2 * 24 * 3600 * 1000 });
  assert.equal(second.meta.state, "stale");
  assert.equal(attrib.originAsnOf("59.43.18.1", second.index).asn, 4809);
});

test("attrib：prescreen 三层证据分开返回；自检不写回归属", async () => {
  const dir = tmpDir();
  const now = 1_700_000_000_000;
  const ispUrls = ispipUrls({ "chinatelecom.txt": "1.48.0.0/15\n", "unicom_cnc.txt": "1.1.0.0/16\n", "cmcc.txt": "2.2.0.0/16\n", "all_cn.txt": "1.0.0.0/8\n59.43.0.0/16\n", "chinabtn.txt": "", "cernet.txt": "", "gwbn.txt": "" });
  const bgpUrls = {};
  for (const def of attrib.BGP_ASNS) bgpUrls[`https://stat.ripe.net/data/announced-prefixes/data.json?resource=AS${def.asn}`] = JSON.stringify({ data: { prefixes: [{ prefix: def.asn === 4809 ? "59.43.0.0/16" : "1.48.0.0/15" }] } });
  const fetchText = fakeFetcher(Object.assign({}, ispUrls, bgpUrls, { "https://speed.cloudflare.com/cdn-cgi/trace": "ip=1.49.0.9\ncolo=HKG\n" }), { calls: [] });
  const r = await attrib.prescreen(["59.43.18.9", "1.49.0.1", "8.8.8.8"], { cacheDir: dir, fetchText, now: () => now });
  assert.ok(r.ok);
  const a = r.results.find((x) => x.ip === "59.43.18.9");
  assert.equal(a.ispip.carrier, "cn", "59.43 只在 all_cn 表里 → 归为「中国大陆（未细分）」");
  assert.equal(a.origin.asn, 4809);
  assert.equal(a.origin.tier, "premium");
  assert.ok(/起源 ASN ≠ 路径 ASN/.test(r.note));
  const self = await attrib.selfCheck({ cacheDir: dir, fetchText, now: () => now });
  assert.equal(self.layer, "self");
  assert.equal(self.egressIp, "1.49.0.9");
  assert.equal(self.carrier, "ct");
  const after = await attrib.prescreen(["59.43.18.9"], { cacheDir: dir, fetchText: async () => { throw new Error("down"); }, now: () => now });
  assert.equal(after.results[0].origin.asn, 4809, "自检不得覆盖 / 清掉归属与起源数据");
});

/* ================= ③ 来源注册表 ================= */

test("registry：五分类表带时间戳与计数（真实注册表快照）", () => {
  const table = registry.buildTable(REG);
  assert.deepEqual(table.map((x) => x.key), ["official", "as209242", "known", "pending", "isolated"]);
  assert.equal(table[0].count, 15);
  assert.equal(table[1].count, 1);
  assert.equal(table[2].count, 18);
  assert.equal(table[3].count, 3, "待验源 3 个 = linux0922 + luckyops + passerby7890-cfips（2026-12-27 周并）");
  assert.equal(table[4].count, 966, "隔离池 v4 = 136 定版批次 155 条 + +768 净新增 697 条 + passerby7890 净新增 114 条");
  table.forEach((x) => assert.ok(x.at, x.key + " 缺来源时间戳"));
});

test("registry：验纯逐条 PASS/FAIL，官方段与 AS209242 分开计", () => {
  const r = registry.purityCheck(REG);
  assert.equal(r.summary.total, 966);
  assert.equal(r.summary.failed, 4, "linux0922 的 4 个 104.29.* 不在官方段内");
  assert.equal(r.summary.passed, 962);
  const fails = r.rows.filter((x) => !x.pass).map((x) => x.ip).sort();
  assert.deepEqual(fails, ["104.29.111.26", "104.29.124.28", "104.29.125.105", "104.29.126.155"]);
  const text = registry.formatPurityReport(r);
  assert.ok(/^验纯：966 条/.test(text));
  assert.ok(/^FAIL 104\.29\.111\.26:443/m.test(text));
  assert.ok(/^PASS 162\.159\.160\.132:443/m.test(text));
  assert.equal(registry.classifyIp("188.164.248.9", REG).category, "as209242");
  assert.equal(registry.classifyIp("8.8.8.8", REG).category, null);
});

test("registry：上游准入门——隔离池待测条目一律不直接入正式池", () => {
  /* 2026-12-14 两批入池后 linux0922 已无待测条目，改从 +768 组取一条待测条目（准入门对所有隔离组同一套逻辑） */
  const item = REG.isolated.find((g) => g.id === "plus768-2026-12-14").items
    .find((x) => x.status === registry.STATUS_PENDING);
  assert.ok(item, "+768 组应还有待测条目");
  const denied = registry.admissionOf(item, REG);
  assert.equal(denied.admit, false);
  assert.ok(/待 Lei 实线测/.test(denied.reason));
  const passed = registry.admissionOf({ ip: item.ip, status: "measured-pass" }, REG);
  assert.equal(passed.admit, true);
  const failed = registry.admissionOf({ ip: item.ip, status: "measured-fail" }, REG);
  assert.equal(failed.admit, false);
  const offSeg = registry.admissionOf({ ip: "8.8.8.8", status: "measured-pass" }, REG);
  assert.equal(offSeg.admit, false);
});

/* ================= ④ SNI / Host / path 探测 ================= */

test("probe：CF-Ray 404 语义只作附加证据，不产出真 CF 标签", async () => {
  assert.equal(probe.sanitizeSniHost("CloudFlare.com"), "cloudflare.com");
  assert.equal(probe.sanitizeSniHost("bad host"), probe.SNI_DEFAULT_HOST);
  assert.ok(probe.buildSniRequest("example.com", "/x").startsWith("GET /x HTTP/1.1\r\nHost: example.com\r\n"));
  const c1 = probe.classifySniResponse(404, { "cf-ray": "8a1b2c3d4e5f-HKG" });
  assert.equal(c1.ok, true);
  assert.equal(c1.code, "cf-404-ray");
  assert.equal(c1.verdict, "cf-edge-404");
  assert.ok(/反代也可能带 CF-Ray/.test(c1.note));
  const c2 = probe.classifySniResponse(200, { server: "nginx" });
  assert.equal(c2.ok, false);
  assert.equal(c2.verdict, "no-cf-ray");
  const c3 = probe.classifySniResponse(1034, {});
  assert.equal(c3.code, "edge-restricted");
  const res = await probe.sniProbe("1.2.3.4", { host: "cloudflare.com", path: "/" }, {
    wsTransport: async () => ({ status: 404, headers: { "cf-ray": "abc-NRT" } }),
  });
  assert.equal(res.evidence, "additional");
  assert.equal(res.cfRay, "abc-NRT");
  assert.equal(res.verdict, "cf-edge-404");
  assert.ok(!("trueCf" in res) && !("isCf" in res));
  const err = await probe.sniProbe("1.2.3.4", {}, { wsTransport: async () => { throw new Error("tls-error:ECONNRESET"); } });
  assert.equal(err.ok, false);
  assert.equal(err.verdict, "error");
});

/* ================= ⑤ netroute：逐跳 ASN 证据 + 终点命中排序 ================= */

test("netroute：routeTargetHit / sortByTargetHit / pathAsnEvidence 口径", () => {
  const hops = [
    { idx: 1, ip: "192.168.1.1", private: true, asn: null },
    { idx: 2, ip: "202.97.1.1", private: false, asn: 4134, label: "163", tier: "backbone" },
    { idx: 3, ip: "59.43.18.1", private: false, asn: 4809, label: "CN2", tier: "premium" },
    { idx: 4, ip: "162.159.160.1", private: false, asn: 13335, label: "Cloudflare", tier: "cdn" },
  ];
  const ev = netroute.pathAsnEvidence(hops);
  assert.equal(ev.entry.asn, 4134);
  assert.deepEqual(ev.path.map((x) => x.idx), [2, 3, 4]);
  assert.equal(netroute.routeTargetHit({ ok: true, target: "162.159.160.1", hops }), true);
  assert.equal(netroute.routeTargetHit({ ok: true, target: "1.1.1.1", hops }), false);
  const sorted = netroute.sortByTargetHit([
    { ok: true, target: "1.1.1.1", hops },
    { ok: true, target: "162.159.160.1", hops },
    { ok: false, error: "trace-failed" },
  ]);
  assert.equal(sorted[0].target, "162.159.160.1");
  assert.equal(sorted[1].target, "1.1.1.1");
  assert.equal(sorted[2].error, "trace-failed");
});

test("netroute：traceRoute 结果带 targetHit / entryAsn / pathAsns（不混起源 ASN）", async () => {
  const r = await netroute.traceRoute("162.159.160.1", {
    method: "tracert",
    lookup: false,
    timeoutMs: 5000,
  }, {
    platform: "win32",
    hasNexttrace: false,
    runCommand: async () => ({
      ok: true, code: 0, error: null,
      stdout: "  1     1 ms     1 ms     1 ms  192.168.1.1\n  2     5 ms     5 ms     5 ms  202.97.1.1\n  3    30 ms    30 ms    30 ms  162.159.160.1\n",
      stderr: "",
    }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.targetHit, true);
  assert.equal(r.pathAsns.length, 1);
  assert.equal(r.entryAsn.ip, "202.97.1.1");
  assert.equal(r.pathAsns[0].label, "163");
  assert.equal(r.pathAsns[0].asn, null);
  assert.equal(r.pathAsns[0].idx, 2);
  assert.equal(r.originAsn, undefined, "netroute 不出 BGP 起源 ASN，那是 attrib 的事");
});
