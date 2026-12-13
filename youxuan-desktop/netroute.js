/**
 * netroute.js — 桌面版原生「去程路由追踪」（原创代码，无第三方依赖）
 *
 * 为什么是「去程」：这里测的是**本机 → 目标 IP** 这一条路径（traceroute 的
 * 定义）。目标 IP 的**回程**（目标 → 本机）本机测不到，只能由目标机自己跑
 * 或者看第三方 looking glass。所以界面上一律写「去程路由」，不写「线路」
 * 这种含糊说法，免得把去程当成往返都走精品。
 *
 * 两种来源，优先前者：
 *   1. 系统装了 nexttrace（https://github.com/nxtrace/NTrace-core，GPL-3.0）：
 *      只**调用它的命令行**、解析它打印的 JSON / RAW / 文本，不复制它的任何
 *      源码（SYNC-RULES.md 红线）。nexttrace 自带每跳 ASN，最准。
 *   2. 没装 nexttrace：Windows 用系统自带 `tracert -d -w 800 -h 18`，
 *      macOS/Linux 用 `traceroute -n -w 1 -q 1 -m 18`；每跳只有 IP，
 *      再由下面的三网 ASN/网段规则兜底判定。
 *
 * 三网精品线路的判定三层（越靠前越可信，结果里用 source 标出来源）：
 *   segment：已知网段（59.43.* = 电信 CN2、210.51.* 与 218.105.* = 联通 CUII、
 *            202.97.* = 电信 163、219.158.* = 联通 169…）
 *            **223.120.* 不再按网段标 CMIN2（1.3.7 冻结）**：223.120.0.0/16 是 CMI
 *            （AS58453）与 CMIN2（AS58807）共用的大段，只凭前缀分不出来，必须实查 ASN。
 *   asn    ：nexttrace 输出或在线查询拿到的 ASN（AS4809 / AS9929 / AS58807…）
 *   org    ：在线查询只给了运营商标识（如 "Chinatelecom Next Carrying Network"
 *            就是 CN2、asn 给 0 的常见情况）
 * 任何一层都判不出来就只显示 IP，绝不猜。
 *
 * 在线查询（只在没装 nexttrace 或 nexttrace 没给 ASN 时才发）：
 *   ipwho.is（HTTPS，免费、无 key，返回 connection.asn / org / isp）→
 *   失败才试 ipapi.co（HTTPS，免费、无 key，返回 asn / org）。
 *   **一律 HTTPS**：早先的 ip-api.com 明文 HTTP 备援已删除（明文会被中间人
 *   改写 ASN 标签，也会在浏览器/网关侧被拦），代码里不再留 http 分支。
 *   结果按 IP 进内存缓存，同一跳不再重复查；每条查询 2.5 秒超时，整轮还有
 *   总预算（默认 6 秒），超预算就把剩下的跳按“未判定”返回——**绝不为了补
 *   ASN 把界面卡住**。
 */
"use strict";

const { execFile } = require("child_process");
const https = require("https");
const config = require("./config");

/* ================= 常量 ================= */

const ROUTE_DEFAULT_MAX_HOPS = 18;
const ROUTE_TIMEOUT_MS = 45000; /* 单次追踪命令的总超时 */
/* 1.3.10：TCP 模式默认探测 443（Cloudflare 段常规端口），nexttrace 参数 --tcp -p 443 */
const ROUTE_TCP_DEFAULT_PORT = 443;
const ROUTE_LOOKUP_TIMEOUT_MS = 2500; /* 单条在线 ASN 查询超时 */
const ROUTE_LOOKUP_BUDGET_MS = 6000; /* 整轮在线查询总预算（超了就返回未判定） */
const ROUTE_LOOKUP_CONCURRENCY = 3;
const ASN_CACHE_MAX = 1000;

/* 三网 ASN 表：tier = premium（精品/优质线路）/ backbone（普通骨干）/ other */
const ASN_TABLE = {
  4809: { carrier: "ct", tier: "premium", label: "CN2" },
  4134: { carrier: "ct", tier: "backbone", label: "163" },
  4812: { carrier: "ct", tier: "backbone", label: "CTC" },
  /* AS23764 = China Telecom Global（CTGNet）的国际骨干 ASN，不是国内普通段。
     2026-12-05 1.3.8 评审纠偏：以前错误标成 backbone「CTG」并被 rule C 当国内段跳过，
     实际上它承载跨境流量，应是「出境跳」候选/境外段。tier 用 other（不是 premium：
     CTGNet 不是 CN2/CUII/CMIN2 这类精品线路，不能给它加命中）。 */
  23764: { carrier: "ct", tier: "other", label: "CTGNet（国际骨干）" },
  9929: { carrier: "cu", tier: "premium", label: "CUII" },
  10099: { carrier: "cu", tier: "premium", label: "CUG" },
  4837: { carrier: "cu", tier: "backbone", label: "169" },
  17621: { carrier: "cu", tier: "backbone", label: "169" },
  17816: { carrier: "cu", tier: "backbone", label: "169" },
  58807: { carrier: "cm", tier: "premium", label: "CMIN2" },
  /* AS9808 是中国移动国内骨干 CMNET，不是国际出口 CMI（评审纠偏，2026-12-05）；
     国际出口/境外段才是 AS58453 / AS56040（CMI）。 */
  9808: { carrier: "cm", tier: "backbone", label: "CMNET" },
  58453: { carrier: "cm", tier: "backbone", label: "CMI" },
  56040: { carrier: "cm", tier: "backbone", label: "CMI" },
  13335: { carrier: null, tier: "cdn", label: "Cloudflare" },
};

const CARRIER_NAMES = { ct: "电信", cu: "联通", cm: "移动" };

/**
 * 已知网段表（顺序敏感：先具体后笼统）。
 * 依据：2026-12-05 用 ipwho.is 实测核对过 202.97.1.1→AS4134、
 * 219.158.1.1→AS4837、221.183.1.1→AS9808、210.51.1.1→AS9929、
 * 218.105.1.1→AS9929、223.120.128.1→AS58807、223.119.1.1→AS58453；
 * 59.43.* 的 ipwho.is 只给 org「Chinatelecom Next Carrying Network」（CN2 的
 * 官方名字），asn 给 0，所以 CN2 主要靠网段 + org 关键词识别。
 */
const SEGMENT_RULES = [
  /* 59.43.* 统一保守标 CN2：仅凭网段/AS4809 分不出 GT 还是 GIA，
     界面说明也是这个口径（2026-12-05 评审：去掉 59.43.18x/19x 硬标 GIA）。 */
  { re: /^59\.43\./, carrier: "ct", tier: "premium", label: "CN2" },
  { re: /^210\.51\./, carrier: "cu", tier: "premium", label: "CUII" },
  { re: /^218\.105\./, carrier: "cu", tier: "premium", label: "CUII" },
  /* 223.120.0.0/16 是 CMI（AS58453）的大段，公开 trace 里同段既有 CMI 也有 CMIN2，
     没有证据表明「223.120.* 就是 CMIN2」。1.3.7 起冻结这条前缀映射，只认实查 ASN：
     AS58807 标 CMIN2、AS58453 标 CMI（见 ASN_TABLE）。别在这里加回来。 */
  { re: /^202\.97\./, carrier: "ct", tier: "backbone", label: "163" },
  { re: /^219\.158\./, carrier: "cu", tier: "backbone", label: "169" },
  /* 221.183 / 221.176 / 211.136 都是中国移动国内骨干 CMNET 的网段（AS9808），
     与 AS58453/56040 的国际出口 CMI 区分开。 */
  { re: /^221\.183\./, carrier: "cm", tier: "backbone", label: "CMNET" },
  { re: /^221\.176\./, carrier: "cm", tier: "backbone", label: "CMNET" },
  { re: /^211\.136\./, carrier: "cm", tier: "backbone", label: "CMNET" },
];

/* 在线查询只给 org/isp 时按关键词判运营商（顺序敏感） */
const ORG_RULES = [
  { re: /next\s*carrying|cn2|4809/i, carrier: "ct", tier: "premium", label: "CN2" },
  /* CTGNet（China Telecom Global，AS23764）的 org 常写成 China Telecom Global；
     必须先于下面的「China Telecom」国内骨干规则匹配，否则只看 org 时会被误判成 163。 */
  { re: /ctgnet|china\s*telecom\s*global|中国电信国际/i, carrier: "ct", tier: "other", label: "CTGNet（国际骨干）" },
  { re: /china\s*telecom|chinatelecom|chinanet|中国电信/i, carrier: "ct", tier: "backbone", label: "163" },
  { re: /china\s*unicom|chinaunicom|unicom|中国联通|中国网通/i, carrier: "cu", tier: "backbone", label: "169" },
  { re: /china\s*mobile\s*international|cmi/i, carrier: "cm", tier: "backbone", label: "CMI" },
  { re: /china\s*mobile|中国移动/i, carrier: "cm", tier: "backbone", label: "CMNET" },
];

/* ================= 探测协议（1.3.10） =================
   protocol:
     "icmp"（默认）/ "auto"：系统 tracert / traceroute，或 nexttrace 的默认 ICMP 模式；
       与 1.3.9 及以前完全一致（auto 只为兼容旧调用方，行为等同 icmp）。
     "tcp"：nexttrace --tcp -p <port>（默认 443），发 TCP SYN 出去。手机流量常把
       ICMP 过滤掉，ICMP 追踪到不了目标；TCP 443 一般放行，能拿到真实终点。
       没装 nexttrace 时**必须报错**（tcp-needs-nexttrace），系统自带 tracert /
       traceroute 不支持 TCP 模式，禁止静默降级成 ICMP。
   TCP 模式解析不出任何跳时也**不回退**系统工具（那等于降级成 ICMP），直接报
   tcp-no-output，由用户决定切回 ICMP。 */
const TCP_NEEDS_NEXTTRACE_MESSAGE = "当前未检测到 nexttrace，系统自带工具不支持 TCP 路由追踪；请先安装 nexttrace（如 winget install nxtrace.nexttrace）或切回 ICMP 模式";

/** 协议名收敛：只认 tcp；icmp / auto / 空 / 其他一律按 icmp（保持旧行为） */
function normalizeProtocol(v) {
  return String(v == null ? "" : v).trim().toLowerCase() === "tcp" ? "tcp" : "icmp";
}

/** TCP 端口收敛到 1–65535，非法给 443 */
function normalizeTcpPort(v) {
  const n = Math.round(Number(v));
  if (!isFinite(n) || n < 1 || n > 65535) return ROUTE_TCP_DEFAULT_PORT;
  return n;
}

/**
 * nexttrace 参数构造（纯函数，可单测）：
 *   ICMP：--json -m 18 <ip>（与 1.3.9 一致）
 *   TCP ：--json --tcp -p 443 -m 18 <ip>
 * --json 必须在，parseNexttrace 靠它拿每跳 ASN；-m 跳数上限两种模式都带。
 */
function buildNexttraceArgs(maxHops, ip, protocol, port) {
  const m = String(Math.max(1, Math.min(64, Math.round(Number(maxHops) || ROUTE_DEFAULT_MAX_HOPS))));
  if (normalizeProtocol(protocol) === "tcp") {
    return ["--json", "--tcp", "-p", String(normalizeTcpPort(port)), "-m", m, String(ip)];
  }
  return ["--json", "-m", m, String(ip)];
}

/* ================= IP 工具 ================= */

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

/** 私网 / 回环 / 链路本地 / CGNAT：这些跳查 ASN 没意义，也不该发请求出去 */
function isPrivateIp(ip) {
  if (!isIPv4(ip)) return true;
  const [a, b] = ip.split(".").map(Number);
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; /* CGNAT 100.64/10 */
  if (a >= 224) return true; /* 组播 / 保留 */
  return false;
}

/** 目标合法性：IPv4 字面量，或只含主机名允许字符的域名 */
function sanitizeTarget(target) {
  if (typeof target !== "string") return null;
  const s = target.trim();
  if (!s || s.length > 253) return null;
  if (isIPv4(s)) return s;
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(s)) return null;
  if (s.indexOf("..") >= 0) return null;
  return s;
}

/* ================= 判定（纯函数，可单测） ================= */

/** "AS4809" / "4809" / 4809 → 4809；拿不到返回 null */
function parseAsnNumber(v) {
  if (typeof v === "number" && isFinite(v) && v > 0) return Math.round(v);
  if (typeof v !== "string") return null;
  const m = /(\d{1,10})/.exec(v.replace(/^as/i, "").trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

function asnInfo(asn) {
  const n = parseAsnNumber(asn);
  if (!n) return null;
  return ASN_TABLE[n] || null;
}

function segmentInfo(ip) {
  if (!isIPv4(ip)) return null;
  for (const r of SEGMENT_RULES) {
    if (r.re.test(ip)) return { carrier: r.carrier, tier: r.tier, label: r.label };
  }
  return null;
}

function orgInfo(org) {
  if (typeof org !== "string" || !org) return null;
  for (const r of ORG_RULES) {
    if (r.re.test(org)) return { carrier: r.carrier, tier: r.tier, label: r.label };
  }
  return null;
}

/**
 * 给一跳定线路。lookup = {asn, org, isp}（可能为空）。
 * 返回 {carrier, tier, label, source} 或 null。
 * source: segment / asn / org / asn-only（只知道 ASN 号，不在三网表里）
 */
function classifyHop(ip, lookup) {
  const seg = segmentInfo(ip);
  if (seg) return { ...seg, source: "segment" };
  const info = lookup || {};
  const byAsn = asnInfo(info.asn);
  if (byAsn) return { ...byAsn, source: "asn" };
  const byOrg = orgInfo(info.org) || orgInfo(info.isp);
  if (byOrg) return { ...byOrg, source: "org" };
  const n = parseAsnNumber(info.asn);
  if (n) return { carrier: null, tier: "other", label: "AS" + n, source: "asn-only", asn: n };
  return null;
}

/* ================= 输出解析（纯函数，可单测） ================= */

/** 从一段文本里挑出所有 IPv4（保序、去重） */
function pickIps(s) {
  const out = [];
  const re = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/g;
  let m;
  while ((m = re.exec(String(s || "")))) {
    if (isIPv4(m[1]) && out.indexOf(m[1]) < 0) out.push(m[1]);
  }
  return out;
}

/** 最小 RTT（毫秒）；没有数字返回 null */
function pickMs(s) {
  const re = /(\d+(?:\.\d+)?)\s*ms/g;
  let m;
  let best = null;
  while ((m = re.exec(String(s || "")))) {
    const v = Number(m[1]);
    if (isFinite(v) && (best == null || v < best)) best = v;
  }
  return best;
}

/**
 * 解析 tracert / traceroute 的文本输出（两者行格式一样：序号 + 若干 RTT + IP）。
 * 超时跳（`* * *` / “请求超时”）保留为一个 ip:null 的跳，界面显示成空档，
 * 不要静默丢掉——丢掉了会让人以为路径只有 5 跳。
 * opts.family：不做区分，IPv4 直接抓；IPv6 目标这里不解析（本项目只测 IPv4）。
 */
function parseHopLines(text) {
  const hops = [];
  const lines = String(text || "").split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*(\d{1,3})\s+(.*)$/.exec(line);
    if (!m) continue;
    const idx = Number(m[1]);
    if (!(idx >= 1 && idx <= 255)) continue;
    const rest = m[2];
    /* 行首的 mx 记录之类不算（traceroute 头部行不以数字开头，这里再兜一层） */
    if (/^\s*ms\b/.test(rest)) continue;
    const ips = pickIps(rest);
    if (ips.length) {
      hops.push({ idx, ip: ips[0], ms: pickMs(rest), hostname: null, timeout: false });
    } else if (/\*/.test(rest) || /timed\s*out|请求超时|超时/i.test(rest)) {
      hops.push({ idx, ip: null, ms: null, hostname: null, timeout: true });
    }
  }
  /* 同一序号出现多次（traceroute 多路径）只留第一个有 IP 的 */
  const byIdx = new Map();
  for (const h of hops) {
    const prev = byIdx.get(h.idx);
    if (!prev || (!prev.ip && h.ip)) byIdx.set(h.idx, h);
  }
  return Array.from(byIdx.values()).sort((a, b) => a.idx - b.idx);
}

/** nexttrace 的 Address 字段可能是 {IP:"1.2.3.4"} / "1.2.3.4" / {ip:…} */
function nexttraceHopIp(h) {
  if (!h || typeof h !== "object") return null;
  const a = h.Address !== undefined ? h.Address : h.address;
  if (typeof a === "string" && isIPv4(a)) return a;
  if (a && typeof a === "object") {
    const ip = a.IP || a.ip || a.Addr || a.addr;
    if (typeof ip === "string" && isIPv4(ip)) return ip;
  }
  const flat = h.IP || h.ip;
  if (typeof flat === "string" && isIPv4(flat)) return flat;
  return null;
}

/** nexttrace 的 RTT 是 time.Duration（纳秒）；有的版本/RAW 给毫秒 */
function nexttraceHopMs(h) {
  if (!h || typeof h !== "object") return null;
  const raw = h.RTT !== undefined ? h.RTT : (h.Rtt !== undefined ? h.Rtt : (h.rtt_ms !== undefined ? h.rtt_ms : h.rtt));
  if (typeof raw === "number" && isFinite(raw)) {
    if (h.rtt_ms !== undefined && raw === h.rtt_ms) return Math.round(raw * 100) / 100;
    /* 纳秒 → 毫秒：> 1e6 一定是 Duration 纳秒（1e6 ns = 1ms，0.5ms 以上才可能） */
    if (raw > 1e6) return Math.round(raw / 1e6 * 100) / 100;
    return Math.round(raw * 100) / 100;
  }
  const rtts = h.Rtts || h.RTTS || h.rtts;
  if (Array.isArray(rtts) && rtts.length) {
    const nums = rtts.map((x) => (typeof x === "number" ? (x > 1e6 ? x / 1e6 : x) : null)).filter((x) => x != null && isFinite(x));
    if (nums.length) return Math.round(Math.min.apply(null, nums) * 100) / 100;
  }
  return null;
}

function nexttraceHopGeo(h) {
  const g = (h && (h.Geo || h.geo)) || null;
  if (!g || typeof g !== "object") return null;
  const asn = parseAsnNumber(g.asnumber !== undefined ? g.asnumber : (g.asn || g.ASN));
  const org = g.owner || g.isp || g.domain || "";
  const isp = g.isp || "";
  if (!asn && !org) return null;
  return { asn, org, isp };
}

function hopFromNexttrace(h, ttl) {
  const ip = nexttraceHopIp(h);
  if (!ip) {
    if (h && (h.Success === false || h.success === false)) {
      return { idx: ttl, ip: null, ms: null, hostname: null, timeout: true };
    }
    return null;
  }
  return {
    idx: ttl,
    ip,
    ms: nexttraceHopMs(h),
    hostname: (h && (h.Hostname || h.hostname)) || null,
    timeout: false,
    lookup: nexttraceHopGeo(h),
  };
}

/**
 * 解析 nexttrace 输出，三种形态都吃：
 *   ① `--json`：单个 JSON 文档 {Hops:[[hop,hop],[...]], TraceMapUrl:"…"}；
 *      hop 字段是 Go 默认序列化名（Success/Address.IP/RTT/Geo.asnumber）；
 *   ② `--mtr --json` 的 NDJSON（每行一个 {type:"probe", record:{ttl,ip,rtt_ms,asn}}）；
 *   ③ `--raw`/`-r` 的管道格式：ttl|ip|ptr|rtt|asn|country|prov|city|district|owner|lat|lng。
 * 都失败返回 []（调用方回退系统 traceroute）。
 */
function parseNexttrace(text) {
  const src = String(text || "").trim();
  if (!src) return [];

  /* ① 单个 JSON 文档：先整体 parse，失败再截取第一个 { 到最后一个 } */
  const tryJson = (s) => {
    try {
      return JSON.parse(s);
    } catch (e) {
      return null;
    }
  };
  let obj = tryJson(src);
  if (!obj) {
    const a = src.indexOf("{");
    const b = src.lastIndexOf("}");
    if (a >= 0 && b > a) obj = tryJson(src.slice(a, b + 1));
  }
  if (obj && Array.isArray(obj.Hops)) {
    const hops = [];
    obj.Hops.forEach((attempts, i) => {
      const list = Array.isArray(attempts) ? attempts : [attempts];
      let chosen = null;
      for (const h of list) {
        const hop = hopFromNexttrace(h, i + 1);
        if (hop && hop.ip) { chosen = hop; break; }
        if (hop && !chosen) chosen = hop;
      }
      if (chosen) hops.push(chosen);
    });
    if (hops.length) return hops;
  }

  /* ② NDJSON */
  const lines = src.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
  if (lines.length > 1 || (lines.length === 1 && /"schema_version"|"type"\s*:/.test(lines[0]))) {
    const byTtl = new Map();
    for (const line of lines) {
      let ev = null;
      try { ev = JSON.parse(line); } catch (e) { continue; }
      if (!ev || typeof ev !== "object") continue;
      const rec = ev.record || (ev.type === "probe" ? ev.record : null);
      if (!rec) continue;
      const ttl = Number(rec.ttl);
      if (!(ttl >= 1 && ttl <= 255)) continue;
      const ip = typeof rec.ip === "string" && isIPv4(rec.ip) ? rec.ip : null;
      const prev = byTtl.get(ttl);
      const cand = ip
        ? { idx: ttl, ip, ms: typeof rec.rtt_ms === "number" ? Math.round(rec.rtt_ms * 100) / 100 : null, hostname: rec.host || null, timeout: false, lookup: { asn: parseAsnNumber(rec.asn), org: rec.owner || "", isp: rec.owner || "" } }
        : { idx: ttl, ip: null, ms: null, hostname: null, timeout: true };
      if (!prev || (!prev.ip && cand.ip)) byTtl.set(ttl, cand);
    }
    if (byTtl.size) return Array.from(byTtl.values()).sort((a, b) => a.idx - b.idx);
  }

  /* ③ RAW 管道格式 */
  const rawHops = [];
  for (const line of src.split(/\r?\n/)) {
    const parts = line.trim().split("|");
    if (parts.length < 5) continue;
    const ttl = Number(parts[0]);
    if (!(ttl >= 1 && ttl <= 255)) continue;
    const ip = isIPv4(parts[1]) ? parts[1] : null;
    if (!ip) continue;
    const rtt = Number(parts[3]);
    rawHops.push({
      idx: ttl,
      ip,
      ms: isFinite(rtt) ? Math.round(rtt * 100) / 100 : null,
      hostname: parts[2] || null,
      timeout: false,
      lookup: { asn: parseAsnNumber(parts[4]), org: parts[9] || "", isp: parts[9] || "" },
    });
  }
  return rawHops;
}

/* ================= 1.3.18：逐跳 ASN 证据 + 终点命中优先排序（纯函数，可单测）

   证据分级的口径（全端文案共用）：
     - 入口 ASN：路径上第一个公网跳的 ASN（可能是本机接入运营商，不是目标）；
     - 路径 ASN：逐跳 ASN 列表（traceroute 项的事）；
     - 标签：本模块按 ASN / 网段推出的三网精品标签。
   三者分开存、分开展示，明确「起源 ASN ≠ 路径 ASN」——BGP 起源判定在 attrib.js，
   只说明目标前缀由谁公告，不能拿来当逐跳归因。 */

/** 这次 trace 有没有真正到达目标 IP（目标自己回了应答） */
function routeTargetHit(result) {
  if (!result || !result.ok) return false;
  if (typeof result.targetHit === "boolean") return result.targetHit;
  const target = result.target;
  return !!(target && Array.isArray(result.hops) && result.hops.some((h) => h && h.ip === target));
}

/** 终点命中优先排序（稳定，不改同组内原顺序）：到目标的在前，其余在后 */
function sortByTargetHit(results) {
  const list = Array.isArray(results) ? results.slice() : [];
  return list
    .map((r, i) => ({ r, i, hit: routeTargetHit(r) ? 1 : 0 }))
    .sort((a, b) => (b.hit - a.hit) || (a.i - b.i))
    .map((x) => x.r);
}

/** 从逐跳结果提取入口 ASN / 路径 ASN（纯函数，给证据分级展示用）。
    有 ASN 记 ASN；只有网段/运营商名称标签时也记一条（label 来源标清楚），
    这样系统 tracert（没有每跳 ASN）也能看出路径经过了哪些已识别段。 */
function pathAsnEvidence(hops) {
  const list = Array.isArray(hops) ? hops : [];
  const path = [];
  let entry = null;
  for (const h of list) {
    if (!h || !h.ip || h.private) continue;
    if (!h.asn && !h.label) continue;
    const rec = { idx: h.idx, ip: h.ip, asn: h.asn || null, label: h.label || "", tier: h.tier || null, source: h.source || null };
    path.push(rec);
    if (!entry) entry = rec;
  }
  return { entry, path };
}

/* ================= 汇总（纯函数，可单测） ================= */

/**
 * 把逐跳结果压成一句结论：
 *   { premium:[{carrier,label,ip}], carriers:["ct"], text:"…", degraded:false }
 * 只报“去程经过哪些精品段”，不推断回程，也不承诺带宽。
 */
function summarizeRoute(hops) {
  const list = Array.isArray(hops) ? hops : [];
  const premium = [];
  const carriers = [];
  const byCarrier = new Map();
  for (const h of list) {
    if (!h || !h.ip || !h.tier) continue;
    if (h.tier !== "premium") continue;
    const carrier = h.carrier || "?";
    const prev = byCarrier.get(carrier);
    if (!prev) {
      const rec = { carrier: h.carrier || null, label: h.label || "", ip: h.ip };
      byCarrier.set(carrier, rec);
      premium.push(rec);
      if (h.carrier && carriers.indexOf(h.carrier) < 0) carriers.push(h.carrier);
      continue;
    }
    /* 同一运营商只报一次：有更具体的说法（CMIN2 / CUII / CUG）时换掉笼统的；
     CN2 不再硬拆 GT/GIA（见 SEGMENT_RULES），所以这里也不再拿 GIA 做优先级。 */
    if (h.label && /CMIN2|CUII|CUG/.test(h.label) && !/CMIN2|CUII|CUG/.test(prev.label)) {
      prev.label = h.label;
      prev.ip = h.ip;
    }
  }
  let text;
  if (!premium.length) {
    text = "去程未见三网精品段（只能说明这一段路径没走到 CN2/CUII/CMIN2，不代表回程或整条线路）";
  } else {
    text = "去程命中：" + premium.map((p) => (CARRIER_NAMES[p.carrier] || "未知") + " " + p.label).join(" · ")
      + "（按 ASN / 已知网段推断，去程专指本机 → 目标这一段）";
  }
  return { premium, carriers, text };
}

/* ================= rule C（狩猎判定，纯函数，可单测） =================
   对齐《三网精品狩猎方案》§3.4：
     - 出境跳之后出现 AS4809 / AS9929 / AS58807（含 59.43.* / 210.51.* / 218.105.*
       的前缀兜底）→ 命中；
     - 命中且连续 ≥2 跳 → high；只有 1 跳（或不相邻）→ transit_single_hop；
     - 未判定跳（没有 ASN 也没有网段标签）> 40% → low_confidence（没命中时也标，
       因为这种 trace 的「没命中」本身不可信）；
     - `* * *`（超时跳）永远不算命中。

   「出境跳」怎么定（可解释、不依赖地理位置库）：从第 1 跳起跳过本机私网跳和
   国内普通接入/骨干跳（163 / 169 / CMNET / CTC / CMI），第一个不是这些的
   公网跳就是出境跳。这样 202.97（163）之后紧跟的 59.43（CN2）本身就算「出境跳
   那一跳」，不会被当成国内段漏掉；纯 169 一路到 Cloudflare 的路径出境跳就是 CF
   边缘，后面没有精品段，判不命中。
   **AS23764（CTGNet，中国电信国际）不在这里**：它是国际骨干/境外段，跳过它
   会把出境跳往后推错（1.3.8 修正）。CTGNet 只有 ASN/org 能认，网段不猜。 */

const RULE_C_PREMIUM_LABELS = ["CN2", "CUII", "CMIN2"];
/* 只有真正的国内接入/骨干 label。AS23764（CTGNet）是国际骨干，绝不列进来。 */
const DOMESTIC_BACKBONE_LABELS = ["163", "169", "CMNET", "CTC", "CMI"];

/** 这一跳是不是 rule C 认的优质段（CN2 / CUII / CMIN2，含前缀兜底判出来的） */
function isRuleCPremiumHop(h) {
  return !!(h && h.ip && h.tier === "premium" && RULE_C_PREMIUM_LABELS.indexOf(h.label) >= 0);
}

/** 这一跳算不算「国内普通段」（本机私网 + 国内接入/骨干，不含精品段） */
function isDomesticHop(h) {
  if (!h || !h.ip) return false;
  if (h.private) return true;
  if (!h.carrier) return false;
  if (h.tier === "premium") return false;
  if (DOMESTIC_BACKBONE_LABELS.indexOf(h.label) >= 0) return true;
  return h.tier === "backbone";
}

/**
 * 对一次去程追踪的逐跳结果做 rule C 判定。
 * 输入：finishRoute 产出的 cleanHops（带 private / asn / tier / label）。
 * 返回：
 *   { hit, confidence, exitHop, premiumHops:[{idx,ip,label,carrier,asn}],
 *     consecutive, unknownHops, publicHops, unknownRatio, reasons:[…] }
 * confidence：high / transit_single_hop / low_confidence / undetermined
 */
function evaluateRuleC(hops) {
  const list = (Array.isArray(hops) ? hops : []).filter((h) => h && h.idx >= 1);
  const publicHops = list.filter((h) => h.ip && !h.private);
  const unknownHops = publicHops.filter((h) => !h.tier && !h.asn && !h.label);
  const unknownRatio = publicHops.length ? unknownHops.length / publicHops.length : 1;

  let exitHop = null;
  for (const h of list) {
    if (!h.ip) continue; /* 超时跳不改变「出境点」的位置 */
    if (isDomesticHop(h)) continue;
    exitHop = h.idx;
    break;
  }

  const hits = exitHop == null ? [] : publicHops.filter((h) => h.idx >= exitHop && isRuleCPremiumHop(h));

  let consecutive = 0;
  let run = 0;
  for (let i = 0; i < hits.length; i++) {
    if (i > 0 && hits[i].idx - hits[i - 1].idx === 1) run += 1;
    else run = 1;
    if (run > consecutive) consecutive = run;
  }

  let confidence = "undetermined";
  if (hits.length && consecutive >= 2) confidence = "high";
  else if (!publicHops.length) confidence = "undetermined"; /* 全超时/全私网：没有数据，不标低置信 */
  else if (unknownRatio > 0.4) confidence = "low_confidence";
  else if (hits.length >= 1) confidence = "transit_single_hop";

  const reasons = [];
  if (!publicHops.length) {
    reasons.push("没有收到任何公网跳的应答（目标可能禁 ICMP / traceroute），无法判定");
  } else if (exitHop == null) {
    reasons.push("整条路径都是本机私网 / 国内普通骨干，没找到出境跳");
  } else {
    reasons.push("第 " + exitHop + " 跳之后按出境段判定");
  }
  if (hits.length) {
    reasons.push("出境跳后命中 " + hits.map((h) => h.label + "@" + h.idx).join("、")
      + (consecutive >= 2 ? "（连续 " + consecutive + " 跳）" : "（不连续 / 单跳）"));
  } else if (publicHops.length) {
    reasons.push("出境跳后未见 CN2 / CUII / CMIN2");
  }
  if (publicHops.length && unknownRatio > 0.4) {
    reasons.push("未判定跳 " + unknownHops.length + "/" + publicHops.length + " = "
      + Math.round(unknownRatio * 100) + "% > 40%，结论不可信");
  }

  return {
    hit: hits.length > 0,
    confidence,
    exitHop,
    premiumHops: hits.map((h) => ({ idx: h.idx, ip: h.ip, label: h.label, carrier: h.carrier || null, asn: h.asn || null })),
    consecutive,
    unknownHops: unknownHops.length,
    publicHops: publicHops.length,
    unknownRatio,
    reasons,
  };
}

/* ================= 在线 ASN 查询（带缓存 + 超时） ================= */

const asnCache = new Map(); /* ip -> {asn, org, isp, cc} | null */

function cacheSet(ip, val) {
  if (asnCache.size >= ASN_CACHE_MAX) {
    const first = asnCache.keys().next();
    if (!first.done) asnCache.delete(first.value);
  }
  asnCache.set(ip, val);
}

function httpGetText(url, timeoutMs, deps) {
  const doFetch = (deps && deps.httpGetText) || defaultHttpGetText;
  return doFetch(url, timeoutMs);
}

function defaultHttpGetText(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      reject(new Error("bad-url"));
      return;
    }
    /* 只允许 HTTPS：ASN 标签走明文 HTTP 会被中间人改写，也过不了有些网关。
       想加新查询源就加 https 地址，不要在这里开 http 口子。 */
    if (u.protocol !== "https:") {
      reject(new Error("https-only"));
      return;
    }
    const req = https.get(u, { timeout: timeoutMs, headers: { "User-Agent": "youxuan-desktop/route" } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error("http-" + res.statusCode));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on("data", (d) => {
        total += d.length;
        if (total > 64 * 1024) {
          req.destroy();
          reject(new Error("too-large"));
          return;
        }
        chunks.push(d);
      });
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

/**
 * 查一个 IP 的 ASN / 运营商标识。命中缓存直接返回；私网直接返回 null（不发请求）。
 * 返回 {asn, org, isp, cc} 或 null。任何失败都静默返回 null——追踪结果里
 * 少一个 ASN 标签没关系，卡住或抛错才不行。
 */
/* 全部是 HTTPS 源（顺序 = 尝试顺序）：ipwho.is 主查询，ipapi.co 备援。
   两家都免费、无 key；一个 IP 查失败才试下一家，都失败就静默返回 null。 */
const ASN_LOOKUP_PROVIDERS = [
  {
    name: "ipwho.is",
    url: (ip) => "https://ipwho.is/" + ip,
    parse: (j) => {
      if (!j || j.success === false) return null;
      const c = j.connection || {};
      const asn = parseAsnNumber(c.asn);
      const org = typeof c.org === "string" ? c.org : "";
      const isp = typeof c.isp === "string" ? c.isp : "";
      const cc = typeof j.country_code === "string" ? j.country_code : "";
      return (asn || org || isp) ? { asn, org, isp, cc } : null;
    },
  },
  {
    name: "ipapi.co",
    url: (ip) => "https://ipapi.co/" + ip + "/json/",
    parse: (j) => {
      if (!j || j.error) return null;
      const asn = parseAsnNumber(j.asn);
      const org = typeof j.org === "string" ? j.org : "";
      const isp = typeof j.org === "string" ? j.org : "";
      const cc = typeof j.country_code === "string" ? j.country_code : "";
      return (asn || org) ? { asn, org, isp, cc } : null;
    },
  },
];

async function lookupAsn(ip, deps) {
  if (!isIPv4(ip) || isPrivateIp(ip)) return null;
  if (asnCache.has(ip)) return asnCache.get(ip);
  const timeoutMs = (deps && deps.timeoutMs) || ROUTE_LOOKUP_TIMEOUT_MS;
  let out = null;
  for (const p of ASN_LOOKUP_PROVIDERS) {
    try {
      const text = await httpGetText(p.url(ip), timeoutMs, deps);
      out = p.parse(JSON.parse(text));
    } catch (e) {
      out = null;
    }
    if (out) break;
  }
  cacheSet(ip, out);
  return out;
}

/* ================= 命令执行 ================= */

function runCommand(cmd, args, timeoutMs, deps) {
  const doRun = (deps && deps.runCommand) || defaultRunCommand;
  return doRun(cmd, args, timeoutMs);
}

function defaultRunCommand(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === "number" ? err.code : (err ? -1 : 0),
        error: err ? String(err.code || err.message || "error") : null,
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
      });
    });
  });
}

/** 找 nexttrace：先 PATH，再常见的 Homebrew / winget / scoop 目录 */
function candidateNexttracePaths(deps) {
  const platform = (deps && deps.platform) || process.platform;
  if (platform === "win32") {
    const home = process.env.USERPROFILE || "";
    return [
      "nexttrace",
      home + "\\scoop\\shims\\nexttrace.exe",
      home + "\\AppData\\Local\\Microsoft\\WinGet\\Links\\nexttrace.exe",
    ];
  }
  return ["nexttrace"].concat((config.tools && Array.isArray(config.tools.nexttracePaths)) ? config.tools.nexttracePaths.filter(function (p) { return p !== "nexttrace"; }) : []);
}

/** 探测一次并缓存（同一次运行里不重复 --version） */
let nexttraceProbe = null;
async function hasNexttrace(deps) {
  /* 测试注入：false = 没装，{bin} = 装在这个路径 */
  if (deps && typeof deps.hasNexttrace === "boolean") return deps.hasNexttrace;
  if (deps && deps.hasNexttrace && typeof deps.hasNexttrace === "object" && deps.hasNexttrace.bin) return deps.hasNexttrace;
  if (nexttraceProbe !== null) return nexttraceProbe;
  for (const bin of candidateNexttracePaths(deps)) {
    const r = await runCommand(bin, ["--version"], 5000, deps);
    if (r && (r.ok || /nexttrace/i.test(r.stdout + r.stderr)) && !/ENOENT/.test(String(r.error))) {
      nexttraceProbe = { bin };
      return nexttraceProbe;
    }
  }
  nexttraceProbe = false;
  return false;
}

/** 测试用：清掉模块级缓存（nexttrace 探测结果） */
function resetCaches() {
  nexttraceProbe = null;
  asnCache.clear();
}

/* ================= 主流程 ================= */

/**
 * 追踪本机 → target 的去程路由。
 * opts: {maxHops=18, timeoutMs=45000, method="auto"|"nexttrace"|"tracert"|"traceroute",
 *        protocol="icmp"|"auto"|"tcp", tcpPort=443,
 *        lookupBudgetMs=6000, lookup=true}
 * deps: {platform, runCommand, lookups:false|undefined, lookupAsn, hasNexttrace, now}
 * 返回：
 *   { ok:true, target, forward:true, method, protocol, hops:[…], raw:"…", premium:[…],
 *     carriers:[…], summary:"…", elapsedMs, degraded, lookupSkipped }
 *   { ok:false, error:"bad-target"|"no-route-tool"|"trace-failed"|"empty-output"|
 *     "tcp-needs-nexttrace"|"tcp-no-output", message?, protocol? }
 */
async function traceRoute(target, opts, deps) {
  const o = opts || {};
  const d = deps || {};
  const ip = sanitizeTarget(target);
  if (!ip) return { ok: false, error: "bad-target" };
  const maxHops = Math.max(1, Math.min(64, Math.round(Number(o.maxHops) || ROUTE_DEFAULT_MAX_HOPS)));
  const timeoutMs = Math.max(3000, Math.min(180000, Math.round(Number(o.timeoutMs) || ROUTE_TIMEOUT_MS)));
  const protocol = normalizeProtocol(o.protocol);
  const start = Date.now();

  let method = o.method && o.method !== "auto" ? o.method : null;
  let bin = null;
  let args = null;

  if (protocol === "tcp") {
    /* TCP 模式只认 nexttrace：系统自带工具做不了 TCP SYN 追踪，没装就明确报错，
       绝不静默降级成 ICMP（那会把手机流量的 ICMP 过滤问题带回来）。 */
    if (method && method !== "nexttrace") {
      return { ok: false, error: "tcp-needs-nexttrace", target: ip, forward: true, method: "nexttrace", protocol: "tcp", message: TCP_NEEDS_NEXTTRACE_MESSAGE };
    }
    let nt = await hasNexttrace(d);
    if (nt === true) nt = { bin: "nexttrace" };
    if (!nt || !nt.bin) {
      return { ok: false, error: "tcp-needs-nexttrace", target: ip, forward: true, method: "nexttrace", protocol: "tcp", message: TCP_NEEDS_NEXTTRACE_MESSAGE };
    }
    method = "nexttrace";
    bin = nt.bin;
    args = buildNexttraceArgs(maxHops, ip, "tcp", o.tcpPort);
  } else if (!method) {
    const nt = await hasNexttrace(d);
    if (nt && nt.bin) {
      method = "nexttrace";
      bin = nt.bin;
      args = buildNexttraceArgs(maxHops, ip, "icmp");
    } else {
      method = (d.platform || process.platform) === "win32" ? "tracert" : "traceroute";
    }
  } else if (method === "nexttrace") {
    const nt = await hasNexttrace(d);
    if (nt === true) bin = "nexttrace";
    else bin = (nt && nt.bin) ? nt.bin : "nexttrace";
    args = buildNexttraceArgs(maxHops, ip, "icmp");
  }

  if (method === "tracert") {
    bin = "tracert";
    args = ["-d", "-w", "800", "-h", String(maxHops), ip];
  } else if (method === "traceroute") {
    bin = "traceroute";
    args = ["-n", "-w", "1", "-q", "1", "-m", String(maxHops), ip];
  }

  if (!bin) return { ok: false, error: "no-route-tool" };

  let run = await runCommand(bin, args, timeoutMs, d);
  /* macOS 的 traceroute 在 /usr/sbin，非登录 shell 的 PATH 常常没有 */
  if (!run.ok && /ENOENT/.test(String(run.error)) && method === "traceroute") {
    run = await runCommand("/usr/sbin/traceroute", args, timeoutMs, d);
  }
  const raw = (run.stdout || "") + (run.stderr ? "\n" + run.stderr : "");

  /* 命令根本不存在：单独给 no-route-tool，别和“跑了但没输出”混为一谈。
     Windows 自带 tracert、macOS 自带 /usr/sbin/traceroute；Linux 需要装
     traceroute，或者直接装 nexttrace（带每跳 ASN，最准）。 */
  if (!run.ok && /ENOENT/.test(String(run.error))) {
    /* TCP 模式下 nexttrace 就是唯一可用的工具：找不到它仍按「需要 nexttrace」报，
       不给一个会被误读成「系统里什么路由工具都没有」的 no-route-tool。 */
    if (protocol === "tcp") {
      return { ok: false, error: "tcp-needs-nexttrace", target: ip, forward: true, method, protocol, message: TCP_NEEDS_NEXTTRACE_MESSAGE };
    }
    return { ok: false, error: "no-route-tool", target: ip, forward: true, method };
  }

  let hops = [];
  if (method === "nexttrace") {
    hops = parseNexttrace(run.stdout || "");
    if (!hops.length && protocol === "tcp") {
      /* TCP 模式绝不回退系统工具（那等于偷偷降级成 ICMP，手机流量上就是白跑），
         直接把「没拿到跳」告诉用户，让他自己决定切回 ICMP。 */
      return { ok: false, error: "tcp-no-output", target: ip, forward: true, method, protocol, detail: String(run.stderr || run.error || "").slice(0, 300), raw: String(raw || "").slice(0, 2000) };
    }
    if (!hops.length) {
      /* nexttrace 装了但输出解析不了（版本差异 / 没权限发 ICMP）：回退系统工具，
         并在 degraded 里说清楚，不静默假装成功 */
      const fallback = (d.platform || process.platform) === "win32" ? "tracert" : "traceroute";
      const fbArgs = fallback === "tracert"
        ? ["-d", "-w", "800", "-h", String(maxHops), ip]
        : ["-n", "-w", "1", "-q", "1", "-m", String(maxHops), ip];
      const fbBin = fallback === "traceroute" ? "traceroute" : "tracert";
      let fbRun = await runCommand(fbBin, fbArgs, timeoutMs, d);
      if (!fbRun.ok && /ENOENT/.test(String(fbRun.error)) && fallback === "traceroute") {
        fbRun = await runCommand("/usr/sbin/traceroute", fbArgs, timeoutMs, d);
      }
      const fbHops = parseHopLines(fbRun.stdout || "");
      if (fbHops.length) {
        return finishRoute({
          ip, method: fallback, hops: fbHops, raw: (fbRun.stdout || ""), start, protocol: "icmp",
          degraded: "nexttrace 输出无法解析，已回退系统 " + fallback,
          opts: o, deps: d,
        });
      }
      return { ok: false, error: "empty-output", target: ip, forward: true, method, raw };
    }
  } else {
    hops = parseHopLines(run.stdout || "");
  }

  if (!hops.length) {
    /* 命令失败 vs 输出为空要分清：失败给 trace-failed（带 stderr 摘要），
       输出为空给 empty-output，界面提示不一样 */
    if (!run.ok && !(run.stdout || "").trim()) {
      return { ok: false, error: "trace-failed", target: ip, forward: true, method, detail: String(run.stderr || run.error || "").slice(0, 300) };
    }
    return { ok: false, error: "empty-output", target: ip, forward: true, method, raw };
  }

  return finishRoute({ ip, method, hops, raw: run.stdout || "", start, protocol, degraded: null, opts: o, deps: d });
}

/**
 * 补全 ASN → 汇总。在线查询受总预算约束：超时就停，剩下的跳保持“未判定”，
 * 在返回里标 lookupSkipped，界面如实说“部分跳未查 ASN”，不假装全查过。
 */
async function finishRoute(ctx) {
  const { ip, method, hops, raw, start, degraded } = ctx;
  const protocol = ctx.protocol === "tcp" ? "tcp" : "icmp";
  const o = ctx.opts || {};
  const d = ctx.deps || {};
  const budgetMs = Math.max(500, Math.round(Number(o.lookupBudgetMs) || ROUTE_LOOKUP_BUDGET_MS));
  const deadline = Date.now() + budgetMs;
  let lookupSkipped = 0;

  const need = [];
  for (const h of hops) {
    if (!h || !h.ip) continue;
    /* 私网/回环/CGNAT 跳查不到 ASN，也不该为它们发请求：直接留空 */
    if (isPrivateIp(h.ip)) continue;
    const lookup = h.lookup || null;
    const cls = classifyHop(h.ip, lookup);
    if (cls && cls.source !== "asn-only" && cls.source !== "org") {
      h.carrier = cls.carrier;
      h.tier = cls.tier;
      h.label = cls.label;
      h.source = cls.source;
      if (lookup && lookup.asn) h.asn = lookup.asn;
      continue;
    }
    if (lookup && (lookup.asn || lookup.org)) {
      h.carrier = cls ? cls.carrier : null;
      h.tier = cls ? cls.tier : (lookup.asn ? "other" : null);
      h.label = cls ? cls.label : (lookup.asn ? "AS" + lookup.asn : "");
      h.source = cls ? cls.source : "lookup";
      if (lookup.asn) h.asn = lookup.asn;
      h.org = lookup.org || h.org || "";
      continue;
    }
    need.push(h);
  }

  const doLookup = o.lookup !== false && !(d && d.lookups === false) && need.length > 0;
  if (doLookup) {
    let idx = 0;
    const lookupFn = (d && d.lookupAsn) || ((addr) => lookupAsn(addr, d));
    async function worker() {
      for (;;) {
        const i = idx++;
        if (i >= need.length) return;
        if (Date.now() >= deadline) {
          lookupSkipped += 1;
          continue;
        }
        const h = need[i];
        let info = null;
        try {
          info = await lookupFn(h.ip);
        } catch (e) {
          info = null;
        }
        if (!info) continue; /* 查不到就保持未判定，不编造 */
        const cls = classifyHop(h.ip, info);
        h.asn = info.asn || null;
        h.org = info.org || info.isp || "";
        if (cls) {
          h.carrier = cls.carrier;
          h.tier = cls.tier;
          h.label = cls.label;
          h.source = cls.source;
        }
      }
    }
    const workers = [];
    for (let w = 0; w < Math.min(ROUTE_LOOKUP_CONCURRENCY, need.length); w++) workers.push(worker());
    await Promise.all(workers);
  }

  const cleanHops = hops.map((h) => ({
    idx: h.idx,
    ip: h.ip || null,
    ms: h.ms == null ? null : h.ms,
    hostname: h.hostname || null,
    timeout: !!h.timeout,
    private: !!h.ip && isPrivateIp(h.ip),
    asn: h.asn || null,
    org: h.org || "",
    carrier: h.carrier || null,
    tier: h.tier || null,
    label: h.label || "",
    source: h.source || null,
  }));

  const sum = summarizeRoute(cleanHops);
  const ruleC = evaluateRuleC(cleanHops);
  const evidence = pathAsnEvidence(cleanHops);
  const targetHit = cleanHops.some((h) => h && h.ip === ip);
  return {
    ok: true,
    target: ip,
    forward: true, /* 去程：本机 → 目标 */
    method,
    protocol,
    hops: cleanHops,
    premium: sum.premium,
    carriers: sum.carriers,
    summary: sum.text,
    ruleC,
    targetHit,
    entryAsn: evidence.entry,
    pathAsns: evidence.path,
    elapsedMs: Date.now() - start,
    degraded: degraded || null,
    lookupSkipped,
    raw: String(raw || "").slice(0, 20000),
  };
}

module.exports = {
  traceRoute,
  normalizeProtocol,
  normalizeTcpPort,
  buildNexttraceArgs,
  TCP_NEEDS_NEXTTRACE_MESSAGE,
  parseHopLines,
  parseNexttrace,
  parseAsnNumber,
  classifyHop,
  segmentInfo,
  asnInfo,
  orgInfo,
  summarizeRoute,
  evaluateRuleC,
  isRuleCPremiumHop,
  routeTargetHit,
  sortByTargetHit,
  pathAsnEvidence,
  sanitizeTarget,
  isPrivateIp,
  isIPv4,
  lookupAsn,
  resetCaches,
  ASN_TABLE,
  SEGMENT_RULES,
  ROUTE_DEFAULT_MAX_HOPS,
  ROUTE_TIMEOUT_MS,
  ROUTE_LOOKUP_TIMEOUT_MS,
  ROUTE_LOOKUP_BUDGET_MS,
  CARRIER_NAMES,
};
