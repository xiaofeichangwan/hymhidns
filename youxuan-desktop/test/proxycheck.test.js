/**
 * test/proxycheck.test.js — 桌面版 1.3.4：代理识别指示
 *
 * 覆盖设计 §六测试清单（hidden_files/2026-12-04-proxy-indicator-design.md）：
 * ① parseProxyString；② decideProxyState 四种组合；③ TUN；④ 换网络；
 * ⑤ 首次运行；⑥ 检测失败；⑦ 注册表解析；⑧ 基线上限；⑨ DOM 断言；
 * ⑩ 版本断言。proxycheck.js 是纯函数 + deps 注入的 Node 模块，直接
 * require；网络/注册表/网卡一律用注入的 stub，不发真实请求（沙箱出口
 * 走代理，任何实测 IP 数字都不可信）。
 */
"use strict";

const VH = require("./version-helper");

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const proxycheck = require("../proxycheck");

const ROOT = path.join(__dirname, "..");
const HTML_PATH = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML_PATH = path.join(ROOT, "index.html");
const DESKTOP_PATH = path.join(ROOT, "desktop.js");
const RENDERER_DESKTOP_PATH = path.join(ROOT, "renderer", "desktop.js");
const PKG_PATH = path.join(ROOT, "package.json");
const LOCK_PATH = path.join(ROOT, "package-lock.json");

const rendererHtml = fs.readFileSync(HTML_PATH, "utf8");
const desktopJs = fs.readFileSync(DESKTOP_PATH, "utf8");

/* ---------- stub 工具 ---------- */

function stubFetch(map) {
  return (url) => {
    const body = map[url];
    if (body instanceof Error) return Promise.reject(body);
    if (body === undefined) return Promise.reject(new Error("no-stub:" + url));
    return Promise.resolve({
      text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
      json: async () => {
        if (typeof body === "string") throw new Error("not-json");
        return body;
      },
    });
  };
}

const TRACE_OK = "fl=1\nip=1.2.3.4\ncolo=HKG\nloc=CN\nwarp=off\ntls=TLSv1.3\nhttp=http/2\n";
const TRACE_PROXY_IP = "fl=1\nip=9.9.9.9\ncolo=LAX\nloc=US\nwarp=off\ntls=TLSv1.3\nhttp=http/2\n";

function stubSession(proxyString, calls) {
  return {
    resolveProxy: async () => {
      if (proxyString instanceof Error) throw proxyString;
      return proxyString;
    },
    forceReloadProxyConfig: async () => { if (calls) calls.push("reload"); },
  };
}

function stubExecFile(stdoutOrError) {
  return (_file, _args, _opts, cb) => {
    if (stdoutOrError instanceof Error) cb(stdoutOrError);
    else cb(null, stdoutOrError);
  };
}

const REG_SAMPLE =
  "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n" +
  "    ProxyEnable    REG_DWORD    0x1\r\n" +
  "    ProxyServer    REG_SZ    127.0.0.1:7890\r\n" +
  "    AutoConfigURL    REG_SZ    \r\n" +
  "    AutoDetect    REG_DWORD    0x0\r\n";

const REG_PAC_SAMPLE =
  "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\r\n" +
  "    ProxyEnable    REG_DWORD    0x0\r\n" +
  "    ProxyServer    REG_SZ    \r\n" +
  "    AutoConfigURL    REG_SZ    http://example.com/proxy.pac\r\n" +
  "    AutoDetect    REG_DWORD    0x0\r\n";

/* ================= ① parseProxyString ================= */

test("1.3.4 parseProxyString：DIRECT / PROXY / SOCKS5 / fallback / PAC 返回 DIRECT", () => {
  assert.equal(proxycheck.parseProxyString("DIRECT").proxyOn, false);
  const p = proxycheck.parseProxyString("PROXY 127.0.0.1:7890");
  assert.equal(p.proxyOn, true);
  assert.equal(p.first, "PROXY 127.0.0.1:7890");
  assert.equal(proxycheck.parseProxyString("SOCKS5 127.0.0.1:10808").proxyOn, true);
  const fb = proxycheck.parseProxyString("PROXY 127.0.0.1:7890; DIRECT");
  assert.equal(fb.proxyOn, true);
  assert.deepEqual(fb.entries, ["PROXY 127.0.0.1:7890", "DIRECT"]);
  assert.equal(proxycheck.parseProxyString("DIRECT").entries.length, 1);
});

test("1.3.4 parseProxyString：空串/异常 → proxyOn=null（解析失败判未知，不默认无代理）", () => {
  for (const bad of ["", "   ", null, undefined, 123]) {
    const r = proxycheck.parseProxyString(bad);
    assert.equal(r.proxyOn, null, JSON.stringify(bad));
    assert.ok(r.error, JSON.stringify(bad));
  }
  const weird = proxycheck.parseProxyString("GIBBERISH 1.2.3.4:5");
  assert.equal(weird.proxyOn, null);
  assert.ok(weird.error);
});

/* ================= ② decideProxyState 四种组合 ================= */

test("1.3.4 decideProxyState：系统代理开 + 出口在基线内 → 代理在线（规则分流，splitTunnel）", () => {
  const baseline = { ips: [{ ip: "1.2.3.4", label: "家里联通" }], knownProxyIps: [] };
  const r = proxycheck.decideProxyState({ proxyOn: true, egressIp: "1.2.3.4", baseline });
  assert.equal(r.state, "proxy");
  assert.equal(r.splitTunnel, true);
  assert.equal(r.inBaseline, true);
});

test("1.3.4 decideProxyState：系统代理开 + 出口不在基线内 → 代理在线", () => {
  const r = proxycheck.decideProxyState({ proxyOn: true, egressIp: "9.9.9.9", baseline: { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] } });
  assert.equal(r.state, "proxy");
  assert.equal(r.splitTunnel, false);
});

test("1.3.4 decideProxyState：系统代理关 + 出口在基线内 → 本地在线", () => {
  const baseline = { ips: [{ ip: "1.2.3.4", label: "家里联通" }], knownProxyIps: [] };
  const r = proxycheck.decideProxyState({ proxyOn: false, egressIp: "1.2.3.4", baseline });
  assert.equal(r.state, "local");
  assert.equal(r.baselineEntry.label, "家里联通");
});

test("1.3.4 decideProxyState：系统代理关 + 出口在 knownProxyIps 里 → 代理在线", () => {
  const baseline = { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [{ ip: "9.9.9.9" }] };
  const r = proxycheck.decideProxyState({ proxyOn: false, egressIp: "9.9.9.9", baseline });
  assert.equal(r.state, "proxy");
  assert.equal(r.knownProxy, true);
});

/* ================= ③ TUN ================= */

test("1.3.4 TUN：系统代理关（DIRECT）+ 出口不在基线且从未见过 → 出口未识别（不是本地在线）", () => {
  const baseline = { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] };
  const r = proxycheck.decideProxyState({ proxyOn: false, egressIp: "9.9.9.9", baseline });
  assert.equal(r.state, "unknown-ip");
});

test("1.3.4 TUN：标记为代理后同一 IP 再出现 → 代理在线", () => {
  const baseline = { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] };
  const marked = proxycheck.addKnownProxyIp(baseline, { ip: "9.9.9.9", asn: 12345, org: "Example Host" });
  assert.equal(marked.knownProxyIps.length, 1);
  const r = proxycheck.decideProxyState({ proxyOn: false, egressIp: "9.9.9.9", baseline: marked });
  assert.equal(r.state, "proxy");
});

/* ================= ④ 换网络 ================= */

test("1.3.4 换网络：基线含家里、公司两个 IP，出口在两者间切换 → 始终本地在线", () => {
  const baseline = { ips: [{ ip: "1.2.3.4", label: "家里联通" }, { ip: "5.6.7.8", label: "公司电信" }], knownProxyIps: [] };
  assert.equal(proxycheck.decideProxyState({ proxyOn: false, egressIp: "1.2.3.4", baseline }).state, "local");
  assert.equal(proxycheck.decideProxyState({ proxyOn: false, egressIp: "5.6.7.8", baseline }).state, "local");
});

test("1.3.4 换网络：第三个新 IP → 出口未识别；确认进基线后 → 本地在线", () => {
  let baseline = { ips: [{ ip: "1.2.3.4" }, { ip: "5.6.7.8" }], knownProxyIps: [] };
  assert.equal(proxycheck.decideProxyState({ proxyOn: false, egressIp: "7.7.7.7", baseline }).state, "unknown-ip");
  baseline = proxycheck.addBaselineIp(baseline, { ip: "7.7.7.7", label: "新网络" });
  assert.equal(baseline.ips.length, 3);
  assert.equal(proxycheck.decideProxyState({ proxyOn: false, egressIp: "7.7.7.7", baseline }).state, "local");
});

/* ================= ⑤ 首次运行 ================= */

test("1.3.4 首次运行：基线为空 + 系统代理关 → 未确认（不是本地在线）；基线为空 + 系统代理开 → 代理在线", () => {
  const empty = { ips: [], knownProxyIps: [] };
  assert.equal(proxycheck.decideProxyState({ proxyOn: false, egressIp: "1.2.3.4", baseline: empty }).state, "unconfirmed");
  assert.equal(proxycheck.decideProxyState({ proxyOn: true, egressIp: "1.2.3.4", baseline: empty }).state, "proxy");
});

test("1.3.4 首次运行：调一次 decideProxyState 不产生基线写入（首次实测 IP 不自动进基线）", () => {
  const baseline = { ips: [], knownProxyIps: [] };
  const before = JSON.stringify(baseline);
  proxycheck.decideProxyState({ proxyOn: false, egressIp: "1.2.3.4", baseline });
  assert.equal(JSON.stringify(baseline), before);
  assert.equal(baseline.ips.length, 0);
});

/* ================= ⑥ 检测失败 ================= */

test("1.3.4 检测失败：trace 超时/解析不到 ip= → 状态未知", async () => {
  const noIp = proxycheck.getEgressIp({ fetch: stubFetch({ [proxycheck.TRACE_URL]: "fl=1\ncolo=HKG\nloc=CN\n" }) });
  assert.equal((await noIp).ok, false);
  const timeout = proxycheck.getEgressIp({ fetch: stubFetch({ [proxycheck.TRACE_URL]: new Error("timeout") }) });
  assert.equal((await timeout).ok, false);

  const st = await proxycheck.checkStatus(
    { session: stubSession("DIRECT"), reload: false, baseline: { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] } },
    { fetch: stubFetch({ [proxycheck.TRACE_URL]: new Error("timeout") }), execFile: stubExecFile(REG_SAMPLE), networkInterfaces: () => ({}) }
  );
  assert.equal(st.state, "error");
  assert.equal(st.egressIp, null);
});

test("1.3.4 检测失败：resolveProxy 抛错 → 状态未知（不猜本地在线）", async () => {
  const st = await proxycheck.checkStatus(
    { session: stubSession(new Error("resolve-failed")), reload: false, baseline: { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] } },
    { fetch: stubFetch({ [proxycheck.TRACE_URL]: TRACE_OK }), execFile: stubExecFile(REG_SAMPLE), networkInterfaces: () => ({}) }
  );
  assert.equal(st.state, "error");
  assert.ok(st.proxyError);
});

test("1.3.4 checkStatus：reload=true 才调 forceReloadProxyConfig；meta 403 时静默回退 trace-only", async () => {
  const calls = [];
  const deps = {
    fetch: stubFetch({
      [proxycheck.TRACE_URL]: TRACE_OK,
      [proxycheck.META_URL]: new Error("403"),
    }),
    execFile: stubExecFile(REG_SAMPLE),
    networkInterfaces: () => ({ "Clash TUN": [{ address: "198.18.0.1", family: 4 }] }),
  };
  const st = await proxycheck.checkStatus(
    { session: stubSession("DIRECT", calls), reload: true, baseline: { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] } },
    deps
  );
  assert.deepEqual(calls, ["reload"]);
  assert.equal(st.state, "local");
  assert.equal(st.egressIp, "1.2.3.4");
  assert.equal(st.asn, null); /* meta 403：ASN 补不到，trace-only，不阻塞判定 */
  assert.equal(st.tunHint, "Clash TUN");

  const calls2 = [];
  await proxycheck.checkStatus(
    { session: stubSession("DIRECT", calls2), reload: false, baseline: { ips: [], knownProxyIps: [] } },
    deps
  );
  assert.deepEqual(calls2, []); /* 60 秒轮询不调 forceReloadProxyConfig */
});

test("1.3.4 getEgressIp：meta 成功时补 ASN/org；warp 字段照原样返回", async () => {
  const r = await proxycheck.getEgressIp({
    fetch: stubFetch({
      [proxycheck.TRACE_URL]: TRACE_OK,
      [proxycheck.META_URL]: { clientIp: "1.2.3.4", asn: 4837, asOrganization: "China Unicom", colo: "HKG" },
    }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.ip, "1.2.3.4");
  assert.equal(r.asn, 4837);
  assert.equal(r.org, "China Unicom");
  assert.equal(r.warp, "off");
});

/* ================= ⑦ 注册表解析 ================= */

test("1.3.4 注册表解析：reg query 输出样例 → ProxyEnable / ProxyServer / AutoConfigURL / AutoDetect", () => {
  const r = proxycheck.parseRegQueryOutput(REG_SAMPLE);
  assert.equal(r.available, true);
  assert.equal(r.proxyEnable, 1);
  assert.equal(r.proxyServer, "127.0.0.1:7890");
  assert.equal(r.autoConfigUrl, null);
  assert.equal(r.autoDetect, 0);
  assert.equal(r.hasPacConfig, false);
});

test("1.3.4 注册表解析：PAC 模式（AutoConfigURL 非空、ProxyEnable=0）仍判有 PAC 配置", () => {
  const r = proxycheck.parseRegQueryOutput(REG_PAC_SAMPLE);
  assert.equal(r.available, true);
  assert.equal(r.proxyEnable, 0);
  assert.equal(r.hasPacConfig, true);
  assert.equal(r.autoConfigUrl, "http://example.com/proxy.pac");
});

test("1.3.4 注册表解析：reg 失败/无输出 → available=false，不阻塞判定", async () => {
  const failed = await proxycheck.readProxyRegistry({ execFile: stubExecFile(new Error("not-found")) });
  assert.equal(failed.available, false);
  const empty = proxycheck.parseRegQueryOutput("");
  assert.equal(empty.available, false);
});

/* ================= ⑧ 基线上限 ================= */

test("1.3.4 基线上限：21 条时淘汰最旧；删除一条后判定随之变化", () => {
  let baseline = { ips: [], knownProxyIps: [] };
  for (let i = 0; i < 20; i++) {
    baseline.ips.push({ ip: "10.0.0." + (i + 1), family: 4, label: "", asn: null, org: null, addedAt: 1000 + i, lastSeenAt: 1000 + i });
  }
  assert.equal(baseline.ips.length, 20); /* 已到上限 */
  baseline = proxycheck.addBaselineIp(baseline, { ip: "10.0.1.1", label: "新" });
  assert.equal(baseline.ips.length, 20); /* 上限 20 */
  assert.equal(proxycheck.findEntry(baseline.ips, "10.0.0.1"), null); /* lastSeenAt 最旧的被淘汰 */
  assert.ok(proxycheck.findEntry(baseline.ips, "10.0.0.2"));
  assert.ok(proxycheck.findEntry(baseline.ips, "10.0.1.1"));

  /* 删除一条后判定随之变化：原来本地在线 → 出口未识别 */
  assert.equal(proxycheck.decideProxyState({ proxyOn: false, egressIp: "10.0.0.2", baseline }).state, "local");
  const removed = proxycheck.removeBaselineIp(baseline, "10.0.0.2");
  assert.equal(removed.removed, true);
  assert.equal(proxycheck.decideProxyState({ proxyOn: false, egressIp: "10.0.0.2", baseline: removed.baseline }).state, "unknown-ip");
});

/* ================= ⑨ DOM 断言 ================= */

test("1.3.4 DOM：#yxProxyBadge + 副文案存在、六个状态 class 齐全、btnRun 接线经 __yxGateRunTest", () => {
  assert.ok(rendererHtml.includes('id="yxProxyBadge"'), "#yxProxyBadge 缺失");
  assert.ok(rendererHtml.includes('id="yxProxySub"'), "#yxProxySub 缺失");
  for (const cls of ["st-local", "st-proxy", "st-unknown-ip", "st-unconfirmed", "st-checking", "st-error"]) {
    assert.ok(rendererHtml.includes(cls), "状态 class 缺失：" + cls);
  }
  assert.ok(rendererHtml.includes("__yxGateRunTest"), "btnRun 接线没经过 __yxGateRunTest");
  assert.ok(rendererHtml.includes('if (window.__yxGateRunTest) { window.__yxGateRunTest(); } else { runTest(); }'), "btnRun 门禁接线不是设计写法（无桥接时须直通 runTest）");
  /* 现有 .onlinebadge 一字不动：paintOnline 仍只改 .onlinebadge，不碰新元素 */
  assert.ok(rendererHtml.includes('<span class="onlinebadge"><span class="dot"></span><span class="otxt">本地网络在线</span></span>'));
});

test("1.3.4 desktop.js：代理识别区 + 门禁 + 轮询/焦点/定时器跳过接线齐全，两份副本一致", () => {
  assert.ok(desktopJs.includes("proxyBaseline: { ips: [], knownProxyIps: [] }"), "DS 默认值缺 proxyBaseline");
  assert.ok(desktopJs.includes('id="yxProxySection"'), "桌面版页缺“代理识别”区");
  assert.ok(desktopJs.includes("window.__yxGateRunTest"), "缺 __yxGateRunTest");
  assert.ok(desktopJs.includes("paintProxyBadge"), "缺 paintProxyBadge");
  assert.ok(desktopJs.includes("refreshProxyStatus({ reload: true })"), "缺全量检测调用");
  assert.ok(desktopJs.includes("refreshProxyStatus({ reload: false, quiet: true })"), "缺 60 秒轻量轮询");
  assert.ok(desktopJs.includes('addEventListener("focus"'), "缺窗口焦点监听");
  assert.ok(desktopJs.includes("定时任务跳过"), "定时器缺代理状态跳过");
  assert.ok(desktopJs.includes("yxProxyConfirmBtn"), "缺确认入口");
  assert.ok(desktopJs.includes("yxProxyMarkProxyBtn"), "缺“这是代理出口”入口");
  /* 根目录与 renderer/ 两份 desktop.js 必须逐字节一致 */
  const rendererDesktop = fs.readFileSync(RENDERER_DESKTOP_PATH, "utf8");
  assert.equal(
    crypto.createHash("md5").update(desktopJs).digest("hex"),
    crypto.createHash("md5").update(rendererDesktop).digest("hex"),
    "desktop.js 与 renderer/desktop.js 不一致"
  );
});

/* ================= ⑩ 版本断言 ================= */

test("版本断言：徽标 1.3.13 · 基于网页版 v34；package.json / package-lock 顶层一致", () => {
  assert.ok(rendererHtml.includes(VH.badge));
  const pkgv = JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version;
  assert.equal(pkgv, VH.pkgVersion);
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
  assert.equal(lock.version, pkgv);
  assert.equal(lock.packages[""].version, pkgv);
  /* 根目录副本与渲染器一致（由发布流程保证，这里只断言关键行在两份里都有） */
  const rootHtml = fs.readFileSync(ROOT_HTML_PATH, "utf8");
  assert.ok(rootHtml.includes(VH.badge));
  assert.ok(rootHtml.includes('id="yxProxyBadge"'));
});

/* ================= 补充：ASN 建议 label ================= */

test("1.3.4 suggestLabel：联通/电信/移动 ASN 建议 label，未知 ASN 留空（不自动放行）", () => {
  assert.equal(proxycheck.suggestLabel(4837), "联通");
  assert.equal(proxycheck.suggestLabel(10099), "联通");
  assert.equal(proxycheck.suggestLabel(4134), "电信");
  assert.equal(proxycheck.suggestLabel(9808), "移动");
  assert.equal(proxycheck.suggestLabel(58807), "移动");
  assert.equal(proxycheck.suggestLabel(12345), "");
  assert.equal(proxycheck.suggestLabel(null), "");
});

/* ================= 1.3.5：代理徽章卡死——主进程硬超时 + 渲染器看门狗 =================
 * 根因（Lei 2026-12-04 Windows 实测）：徽章一直“正在检测…”再也不变。
 * proxycheck.js 三处无超时 await（forceReloadProxyConfig / resolveProxy /
 * traceRes.text()）+ net.fetch 的 AbortController 未必被遵守 → IPC 承诺永不
 * 结算 → renderer/desktop.js 的 proxyChecking 守卫永远 true，60 秒轮询与
 * 焦点刷新全被挡掉。修法：主进程整段硬超时 + 各单步超时；渲染器看门狗复位。 */

function neverSettles() { return new Promise(() => {}); }

test("1.3.5 checkStatus 硬超时：fetch/session/注册表全部永不结算，仍在硬超时内返回 error", async () => {
  const t0 = Date.now();
  const st = await proxycheck.checkStatus(
    {
      session: { forceReloadProxyConfig: neverSettles, resolveProxy: neverSettles },
      reload: true,
      baseline: { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] },
    },
    {
      fetch: neverSettles,
      execFile: () => {}, /* 永不回调 */
      networkInterfaces: () => ({}),
      hardTimeoutMs: 100,
    }
  );
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 5000, "硬超时未生效，耗时 " + elapsed + "ms");
  assert.equal(st.state, "error");
  assert.equal(st.reason, "check-timeout");
  assert.equal(st.error, "check-timeout");
  assert.ok(st.checkedAt);
});

test("1.3.5 getEgressIp：fetch 忽略 signal 永不返回，仍在超时内返回 ok:false", async () => {
  const t0 = Date.now();
  const r = await proxycheck.getEgressIp({ fetch: neverSettles, timeoutMs: 100 });
  assert.ok(Date.now() - t0 < 2000, "fetchWithTimeout 硬兜底未生效");
  assert.equal(r.ok, false);
  assert.equal(r.error, "trace-fetch-failed");
});

test("1.3.5 getEgressIp：traceRes.text() 永不结算 → trace-read-timeout", async () => {
  const r = await proxycheck.getEgressIp({
    fetch: () => Promise.resolve({ text: neverSettles, json: async () => ({}) }),
    readTimeoutMs: 100,
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, "trace-read-timeout");
});

test("1.3.5 checkStatus：resolveProxy 永不结算 → 单步超时，不等整段硬超时", async () => {
  const t0 = Date.now();
  const st = await proxycheck.checkStatus(
    {
      session: { forceReloadProxyConfig: async () => {}, resolveProxy: neverSettles },
      reload: true,
      baseline: { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] },
    },
    {
      fetch: stubFetch({ [proxycheck.TRACE_URL]: TRACE_OK }),
      execFile: stubExecFile(REG_SAMPLE),
      networkInterfaces: () => ({}),
      resolveTimeoutMs: 100,
      hardTimeoutMs: 5000,
    }
  );
  assert.ok(Date.now() - t0 < 2000, "单步超时未生效");
  assert.equal(st.state, "error");
  assert.equal(st.proxyError, "resolve-proxy-timeout");
});

test("1.3.5 checkStatus：forceReloadProxyConfig 永不结算 → 不阻塞，继续用当前配置解析", async () => {
  const t0 = Date.now();
  const st = await proxycheck.checkStatus(
    {
      session: { forceReloadProxyConfig: neverSettles, resolveProxy: async () => "DIRECT" },
      reload: true,
      baseline: { ips: [{ ip: "1.2.3.4" }], knownProxyIps: [] },
    },
    {
      fetch: stubFetch({ [proxycheck.TRACE_URL]: TRACE_OK }),
      execFile: stubExecFile(REG_SAMPLE),
      networkInterfaces: () => ({}),
      reloadTimeoutMs: 100,
      hardTimeoutMs: 5000,
    }
  );
  assert.ok(Date.now() - t0 < 2000, "重读超时未生效");
  assert.equal(st.state, "local");
  assert.equal(st.egressIp, "1.2.3.4");
});

/* ---------- 渲染器看门狗：抽 desktop.js 的 refreshProxyStatus 进 vm 沙箱 ---------- */

function extractFunction(src, name) {
  const re = new RegExp("function " + name + "\\s*\\(");
  const m = re.exec(src);
  assert.ok(m, "function " + name + " not found");
  let i = src.indexOf("{", m.index);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(m.index, j + 1);
    }
  }
  throw new Error("unbalanced braces for " + name);
}

function loadRefreshProxy(getProxyStatusImpl) {
  const calls = { paints: [], logs: [], sections: 0, gets: 0 };
  const sandbox = {
    console,
    setTimeout, /* vm 沙箱默认没有定时器，外面传进去 */
    clearTimeout,
    NATIVE: {
      getProxyStatus: (...a) => { calls.gets++; return getProxyStatusImpl(...a); },
    },
    DS: { proxyBaseline: { ips: [] } },
    proxyChecking: false,
    proxyCheckGen: 0,
    PROXY_CHECK_WATCHDOG_MS: 60, /* 沙箱里把看门狗缩到 60ms，生产值 10000 不动 */
    proxyLoggedError: false,
    lastProxyState: null,
    window: {},
    paintProxyBadge: (st) => calls.paints.push(st && st.state),
    renderProxySection: () => calls.sections++,
    log: (m) => calls.logs.push(m),
    proxyStateText: (s) => s,
    saveDS: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(extractFunction(desktopJs, "refreshProxyStatus"), sandbox);
  return { sandbox, calls };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("1.3.5 看门狗：IPC 永不结算时徽章不永久卡死，守卫复位、本次调用结算、可重试", async () => {
  const { sandbox, calls } = loadRefreshProxy(() => new Promise(() => {}));
  const p1 = sandbox.refreshProxyStatus({});
  assert.equal(sandbox.proxyChecking, true);
  assert.deepEqual([...calls.paints], ["checking"]);
  await sleep(150); /* 看门狗 60ms 已触发 */
  assert.equal(sandbox.proxyChecking, false);
  assert.ok(calls.paints.includes("error"), "徽章应画成“代理状态未知”，实际：" + calls.paints.join(","));
  assert.equal(sandbox.lastProxyState.state, "error");
  assert.equal(sandbox.lastProxyState.error, "proxy-check-timeout");
  /* 本次调用也结算为超时错误态，不挂住调用方（门禁/定时器） */
  const settled = await Promise.race([
    p1.then((v) => ["settled", v && v.state]),
    sleep(200).then(() => ["pending"]),
  ]);
  assert.deepEqual(settled, ["settled", "error"]);
  /* 可重试：第二次调用真的发出 IPC，而不是被守卫挡掉 */
  sandbox.refreshProxyStatus({});
  assert.equal(calls.gets, 2);
  assert.equal(sandbox.proxyChecking, true);
});

test("1.3.5 看门狗：迟到的旧结果不覆盖新检测", async () => {
  const resolvers = [];
  const { sandbox, calls } = loadRefreshProxy(() => new Promise((res) => resolvers.push(res)));
  const p1 = sandbox.refreshProxyStatus({});
  await sleep(150); /* 看门狗复位第一轮 */
  assert.equal(sandbox.proxyChecking, false);
  const p2 = sandbox.refreshProxyStatus({});
  const localState = { state: "local", egressIp: "1.2.3.4", inBaseline: true };
  resolvers[1](localState);
  const st2 = await p2;
  assert.equal(st2.state, "local");
  assert.equal(sandbox.lastProxyState.state, "local");
  /* 第一轮的 IPC 迟到回一个 proxy 结果：代次已变，直接丢弃 */
  resolvers[0]({ state: "proxy", egressIp: "9.9.9.9", inBaseline: false });
  await sleep(20);
  assert.equal(sandbox.lastProxyState.state, "local");
  assert.equal(sandbox.proxyChecking, false);
  await Promise.race([p1, sleep(50)]); /* 第一轮的承诺早已由看门狗结算，不挂住 */
});

test("1.3.5 看门狗静态：desktop.js 有代次守卫与超时错误态，两份副本一致", () => {
  assert.ok(desktopJs.includes("PROXY_CHECK_WATCHDOG_MS"), "缺看门狗超时常量");
  assert.ok(desktopJs.includes("proxyCheckGen"), "缺检测代次");
  assert.ok(desktopJs.includes("proxy-check-timeout"), "缺看门狗超时错误态");
  assert.ok(desktopJs.includes("已复位，点徽章可重试"), "缺看门狗复位日志");
  const rendererDesktop = fs.readFileSync(RENDERER_DESKTOP_PATH, "utf8");
  assert.equal(
    crypto.createHash("md5").update(desktopJs).digest("hex"),
    crypto.createHash("md5").update(rendererDesktop).digest("hex"),
    "desktop.js 与 renderer/desktop.js 不一致"
  );
});
