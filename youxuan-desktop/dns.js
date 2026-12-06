/**
 * dns.js — DNS 推送（原创代码，无第三方依赖）
 *
 * 只在用户明确配置并手动预览之后才写 DNS 记录：
 *  - listRecords：只读读取现有记录
 *  - buildPlan：纯函数，根据现有记录与目标记录算出“新增 / 更新 / 不变”，不发任何写请求
 *  - applyPlan：按计划执行 PUT（更新已有）/ POST（新增）
 *
 * 支持 Cloudflare（必做）、DNSPod、阿里云 DNS（可选）。
 * 所有密钥（Token / Key / Secret）只存在用户本机应用数据里，由调用方传入，
 * 本文件不保存、不打印任何密钥。
 */
"use strict";

const crypto = require("crypto");

function isFn(f) { return typeof f === "function"; }
function fetchImpl(opts) { return (opts && opts.fetchImpl) || fetch; }

/* B4：fetch 统一加超时（默认 20s，可由调用方 opts.timeoutMs 覆盖），
   照 updater.js 的做法用 AbortController；超时后底层的 fetch 抛错，由调用方 catch */
async function fetchJson(url, options, impl) {
  const opts = options || {};
  const timeoutMs = (typeof opts.timeoutMs === "number" && isFinite(opts.timeoutMs) && opts.timeoutMs > 0) ? opts.timeoutMs : 20000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, timeoutMs);
  try {
    const res = await impl(url, { ...opts, signal: opts.signal || ctrl.signal });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { /* 非 JSON */ }
    return { ok: res.ok, status: res.status, data, text };
  } finally {
    clearTimeout(timer);
  }
}

/* 归一化域名：去末尾点、转小写 */
function normName(name) {
  return String(name || "").trim().replace(/\.+$/, "").toLowerCase();
}

/* B1：两边归一化再比对——目标名是裸前缀（"yx"）时，记录的 FQDN（"yx.example.com"）
   以 "目标名." 开头即算同一条；反过来目标是 FQDN、记录是裸名时也一样。
   只比前缀会误伤同名前缀不同的记录（如 yx2），所以要求点号边界。 */
/* B1 配套：记录名与目标名归一化比对。
 * 记录是 FQDN（yx.example.com），目标常是裸前缀（yx、ct.yx）：
 * FQDN = 前缀 + 域名后缀，所以按标签比对——一边的标签序列是另一边的
 * 前缀即匹配（yx ↔ yx.example.com、ct.yx ↔ ct.yx.example.com）。
 * 不能用纯后缀比对：ct.yx.example.com 以 yx.example.com 结尾，但它是
 * 另一个前缀（ct.yx），不是 yx。标签前缀语义也天然防 yx2 误配 yx。 */
function namesMatch(a, b) {
  const na = normName(a), nb = normName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const la = na.split("."), lb = nb.split(".");
  const short = la.length <= lb.length ? la : lb;
  const long = la.length <= lb.length ? lb : la;
  return short.every((lab, i) => lab === long[i]);
}

/* B3 配套：按 IP 地址族选记录类型（IPv6 → AAAA，其余 → A） */
function isIPv6Addr(ip) {
  return /^([0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}$/.test(String(ip || ""));
}
function recordTypeForIp(ip) {
  return isIPv6Addr(ip) ? "AAAA" : "A";
}

/* B3 配套：给一批候选 IP 生成 DNS 目标——IPv4 最快的一个推 A，IPv6 最快的一个推 AAAA；
   只有一种族时只推一条。name/proxied/ttl 由调用方定。 */
function dnsTargetsFor(ips, name, proxied, ttl) {
  const out = [];
  const list = Array.isArray(ips) ? ips : [];
  const v4 = list.find((ip) => typeof ip === "string" && ip && !isIPv6Addr(ip));
  const v6 = list.find((ip) => typeof ip === "string" && ip && isIPv6Addr(ip));
  if (v4) out.push({ name, type: "A", content: v4, ttl: ttl || 60, proxied: !!proxied });
  if (v6) out.push({ name, type: "AAAA", content: v6, ttl: ttl || 60, proxied: !!proxied });
  return out;
}

/* ================= Cloudflare =================
   API: https://api.cloudflare.com/client/v4
   认证：Authorization: Bearer <API Token>（Token 需要 Zone:DNS:Edit 权限） */

async function cfListRecords(cfg, opts) {
  const impl = fetchImpl(opts);
  const zoneId = (cfg.zoneId || "").trim();
  const name = (cfg.recordName || "").trim();
  if (!cfg.token || !zoneId || !name) return { ok: false, error: "missing-config" };
  const base = "https://api.cloudflare.com/client/v4/zones/" + encodeURIComponent(zoneId) + "/dns_records";
  /* B1：Cloudflare 的 name 查询是精确 FQDN 匹配，查裸前缀 "yx" 永远返回空。
     知道 zone 名（cfg.zoneName）时用 FQDN 查；不知道时不带 name 参数拉全量再客户端过滤，
     绝不再拿裸名前缀去问 API。 */
  const zoneName = normName(cfg.zoneName || cfg.domain || "");
  const fqdn = zoneName ? (normName(name).endsWith("." + zoneName) ? normName(name) : normName(name) + "." + zoneName) : null;
  const out = [];
  for (const type of ["A", "AAAA"]) {
    const url = base + "?type=" + type + (fqdn ? "&name=" + encodeURIComponent(fqdn) : "") + "&per_page=100";
    const r = await fetchJson(url, {
      headers: { Authorization: "Bearer " + cfg.token, "Content-Type": "application/json" },
    }, impl);
    if (!r.ok || !r.data || r.data.success !== true) {
      return { ok: false, error: "cf-list-failed:" + r.status, detail: r.data && r.data.errors ? r.data.errors : null };
    }
    (r.data.result || []).forEach((rec) => {
      /* 客户端再按归一化名过滤一次：FQDN 查询已精确过滤时无影响；无 name 参数拉全量时只留目标名 */
      if (!namesMatch(rec.name, name)) return;
      out.push({
        id: rec.id, type: rec.type, name: rec.name, content: rec.content,
        ttl: rec.ttl, proxied: !!rec.proxied,
      });
    });
  }
  return { ok: true, records: out };
}

/**
 * 纯函数：根据现有记录与目标记录算出变更计划（不发请求）。
 * targets: [{name, type, content, ttl?, proxied?}]
 * plan:   [{action:"create"|"update"|"noop", target, existing?, duplicates?}]
 * B1：目标名与记录名都归一化再比对（裸前缀 "yx" 能对上 FQDN "yx.example.com"），
 *   update 路径不再永为 create。
 * B6：比 ttl（目标带 ttl 且与现有不同即 update）；同名同类型有多条记录时，
 *   第一匹配的作 existing，其余的进 duplicates，预览里警告（删除需新能力，先警告）。
 */
function buildPlan(records, targets) {
  const plan = [];
  const recs = records || [];
  (targets || []).forEach((t) => {
    const matches = recs.filter((r) => r.type === t.type && namesMatch(r.name, t.name));
    const ex = matches.length ? matches[0] : null;
    const duplicates = matches.length > 1 ? matches.slice(1) : null;
    const item = { action: "create", target: t, existing: null };
    if (duplicates) item.duplicates = duplicates;
    if (!ex) {
      plan.push(item);
    } else if (ex.content !== t.content
      || (t.proxied !== undefined && !!ex.proxied !== !!t.proxied)
      || (t.ttl != null && ex.ttl != null && Number(ex.ttl) !== Number(t.ttl))) {
      item.action = "update";
      item.existing = ex;
      plan.push(item);
    } else {
      item.action = "noop";
      item.existing = ex;
      plan.push(item);
    }
  });
  return plan;
}

/* 1.3.16（借鉴 CFST-GUI v2.2.7 的 half_success 想法，代码原创）：
   一条目标失败不再中断后面的目标——分流模式（ct/cm/cu）或 A+AAAA 时，
   前面写入成功、后面失败也能落一部分；返回 half=true 让调用方提示「🟡 半成功」，
   而不是笼统报失败。全部失败仍是 ok:false、half:false（与旧行为一致）。 */
function applySummary(applied, failed, error) {
  const wrote = (applied || []).filter((a) => a && a.result !== "noop").length;
  if (failed && failed.length) {
    return {
      ok: false,
      half: wrote > 0,
      applied: applied || [],
      failed,
      error: error || failed[0].error,
      detail: failed[0].detail || null,
    };
  }
  return { ok: true, applied: applied || [], failed: [] };
}

async function cfApplyPlan(cfg, plan, opts) {
  const impl = fetchImpl(opts);
  const zoneId = (cfg.zoneId || "").trim();
  if (!cfg.token || !zoneId) return { ok: false, error: "missing-config" };
  const base = "https://api.cloudflare.com/client/v4/zones/" + encodeURIComponent(zoneId) + "/dns_records";
  const applied = [];
  const failed = [];
  for (const item of plan || []) {
    if (item.action === "noop") { applied.push({ ...item, result: "noop" }); continue; }
    const body = {
      type: item.target.type,
      name: item.target.name,
      content: item.target.content,
      ttl: item.target.ttl || 60,
      proxied: !!item.target.proxied,
    };
    let r;
    if (item.action === "update" && item.existing && item.existing.id) {
      r = await fetchJson(base + "/" + encodeURIComponent(item.existing.id), {
        method: "PUT",
        headers: { Authorization: "Bearer " + cfg.token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }, impl);
    } else {
      r = await fetchJson(base, {
        method: "POST",
        headers: { Authorization: "Bearer " + cfg.token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }, impl);
    }
    if (!r.ok || !r.data || r.data.success !== true) {
      failed.push({ ...item, error: "cf-apply-failed:" + r.status, detail: r.data && r.data.errors ? r.data.errors : null });
      continue;
    }
    applied.push({ ...item, result: "ok", id: r.data.result && r.data.result.id });
  }
  return applySummary(applied, failed);
}

async function cfValidate(cfg, opts) {
  const impl = fetchImpl(opts);
  if (!cfg.token || !cfg.zoneId) return { ok: false, error: "missing-config" };
  const r = await fetchJson(
    "https://api.cloudflare.com/client/v4/zones/" + encodeURIComponent(cfg.zoneId),
    { headers: { Authorization: "Bearer " + cfg.token, "Content-Type": "application/json" } },
    impl
  );
  if (!r.ok || !r.data || r.data.success !== true) return { ok: false, error: "cf-validate-failed:" + r.status };
  return { ok: true, zoneName: r.data.result && r.data.result.name };
}

/* ================= DNSPod =================
   API: https://dnsapi.cn/Record.List / Record.Create / Record.Modify
   认证：login_token=<ID>,<Token>（表单格式），domain 填主域名，sub_domain 填子域名前缀 */

function dnspodForm(obj) {
  return Object.keys(obj).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(obj[k])).join("&");
}

async function dnspodListRecords(cfg, opts) {
  const impl = fetchImpl(opts);
  const loginToken = (cfg.dnspodToken || "").trim();
  const domain = (cfg.dnspodDomain || "").trim();
  const sub = (cfg.recordName || "").trim();
  if (!loginToken || !domain) return { ok: false, error: "missing-config" };
  const r = await fetchJson("https://dnsapi.cn/Record.List", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: dnspodForm({
      login_token: loginToken, format: "json", domain,
      sub_domain: sub, record_type: "", offset: 0, length: 100,
    }),
  }, impl);
  if (!r.ok || !r.data || r.data.status.code !== "1") {
    return { ok: false, error: "dnspod-list-failed:" + (r.data && r.data.status ? r.data.status.code : r.status) };
  }
  const out = ((r.data.records) || []).map((rec) => ({
    id: rec.id, type: rec.type, name: (rec.name === "@" ? domain : rec.name + "." + domain),
    content: rec.value, ttl: Number(rec.ttl) || 600, proxied: false, line: rec.line,
  }));
  return { ok: true, records: out };
}

async function dnspodApplyPlan(cfg, plan, opts) {
  const impl = fetchImpl(opts);
  const loginToken = (cfg.dnspodToken || "").trim();
  const domain = (cfg.dnspodDomain || "").trim();
  if (!loginToken || !domain) return { ok: false, error: "missing-config" };
  const applied = [];
  const failed = [];
  for (const item of plan || []) {
    if (item.action === "noop") { applied.push({ ...item, result: "noop" }); continue; }
    const sub = item.target.name === domain ? "@" : item.target.name.replace(new RegExp("\\." + domain.replace(/\./g, "\\.") + "$"), "");
    let r;
    if (item.action === "update" && item.existing && item.existing.id) {
      r = await fetchJson("https://dnsapi.cn/Record.Modify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: dnspodForm({
          login_token: loginToken, format: "json", domain,
          record_id: item.existing.id, sub_domain: sub,
          record_type: item.target.type, record_line: "默认",
          value: item.target.content, ttl: String(item.target.ttl || 600),
        }),
      }, impl);
    } else {
      r = await fetchJson("https://dnsapi.cn/Record.Create", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: dnspodForm({
          login_token: loginToken, format: "json", domain,
          sub_domain: sub, record_type: item.target.type,
          record_line: "默认", value: item.target.content, ttl: String(item.target.ttl || 600),
        }),
      }, impl);
    }
    if (!r.ok || !r.data || r.data.status.code !== "1") {
      failed.push({ ...item, error: "dnspod-apply-failed", detail: r.data && r.data.status ? r.data.status : null });
      continue;
    }
    applied.push({ ...item, result: "ok" });
  }
  return applySummary(applied, failed);
}

/* ================= 阿里云 DNS =================
   API: https://alidns.aliyuncs.com/ ，签名方式 HMAC-SHA1 + SignatureVersion 1.0（GET）。
   需要 AccessKeyId / AccessKeySecret；只实现读、改、增三步。 */

function aliyunSign(params, secret) {
  const keys = Object.keys(params).sort();
  const canonical = keys.map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(params[k])).join("&");
  const stringToSign = "GET&" + encodeURIComponent("/") + "&" + encodeURIComponent(canonical);
  return crypto.createHmac("sha1", secret + "&").update(stringToSign).digest("base64");
}

function aliyunCall(cfg, action, extra, opts) {
  const impl = fetchImpl(opts);
  const params = {
    Format: "JSON", Version: "2015-01-09", AccessKeyId: cfg.aliyunKey,
    SignatureMethod: "HMAC-SHA1", SignatureVersion: "1.0",
    SignatureNonce: String(Date.now()) + Math.floor(Math.random() * 1e6),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    Action: action,
  };
  Object.assign(params, extra || {});
  params.Signature = aliyunSign(params, cfg.aliyunSecret);
  const query = Object.keys(params).map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(params[k])).join("&");
  return fetchJson("https://alidns.aliyuncs.com/?" + query, {}, impl);
}

async function aliyunListRecords(cfg, opts) {
  if (!cfg.aliyunKey || !cfg.aliyunSecret || !cfg.aliyunDomain) return { ok: false, error: "missing-config" };
  const sub = (cfg.recordName || "").trim();
  /* B7：分页拉全量（PageSize 100），域内 >100 条时第 1 页之后的目标不再被误判为缺失 */
  const out = [];
  let page = 1;
  let total = null;
  for (;;) {
    const r = await aliyunCall(cfg, "DescribeDomainRecords", {
      DomainName: cfg.aliyunDomain,
      RRKeyWord: sub === "@" ? "" : sub, TypeKeyWord: "", PageNumber: page, PageSize: 100,
    }, opts);
    if (!r.ok || !r.data || !r.data.DomainRecords) {
      return { ok: false, error: "aliyun-list-failed:" + (r.data && r.data.Code ? r.data.Code : r.status) };
    }
    const list = r.data.DomainRecords.Record || [];
    list.filter((rec) => (sub === "@" ? rec.RR === "@" : rec.RR === sub)).forEach((rec) => out.push({
      id: rec.RecordId, type: rec.Type, name: rec.RR === "@" ? cfg.aliyunDomain : rec.RR + "." + cfg.aliyunDomain,
      content: rec.Value, ttl: Number(rec.TTL) || 600, proxied: false,
    }));
    total = (typeof r.data.TotalCount === "number") ? r.data.TotalCount : list.length;
    if (list.length < 100 || page * 100 >= total || page >= 20) break;
    page++;
  }
  return { ok: true, records: out };
}

async function aliyunApplyPlan(cfg, plan, opts) {
  if (!cfg.aliyunKey || !cfg.aliyunSecret || !cfg.aliyunDomain) return { ok: false, error: "missing-config" };
  const applied = [];
  const failed = [];
  for (const item of plan || []) {
    if (item.action === "noop") { applied.push({ ...item, result: "noop" }); continue; }
    const rr = item.target.name === cfg.aliyunDomain ? "@" : item.target.name.replace(new RegExp("\\." + cfg.aliyunDomain.replace(/\./g, "\\.") + "$"), "");
    let r;
    if (item.action === "update" && item.existing && item.existing.id) {
      r = await aliyunCall(cfg, "UpdateDomainRecord", {
        RecordId: item.existing.id, RR: rr, Type: item.target.type,
        Value: item.target.content, TTL: String(item.target.ttl || 600),
      }, opts);
    } else {
      r = await aliyunCall(cfg, "AddDomainRecord", {
        DomainName: cfg.aliyunDomain, RR: rr, Type: item.target.type,
        Value: item.target.content, TTL: String(item.target.ttl || 600),
      }, opts);
    }
    if (!r.ok || !r.data || r.data.RecordId === undefined && r.data.Code) {
      failed.push({ ...item, error: "aliyun-apply-failed", detail: r.data && r.data.Code ? r.data : null });
      continue;
    }
    applied.push({ ...item, result: "ok" });
  }
  return applySummary(applied, failed);
}

/* 统一入口：按 provider 分发 */
async function listRecords(provider, cfg, opts) {
  if (provider === "dnspod") return dnspodListRecords(cfg, opts);
  if (provider === "aliyun") return aliyunListRecords(cfg, opts);
  return cfListRecords(cfg, opts);
}

async function applyPlan(provider, cfg, plan, opts) {
  if (provider === "dnspod") return dnspodApplyPlan(cfg, plan, opts);
  if (provider === "aliyun") return aliyunApplyPlan(cfg, plan, opts);
  return cfApplyPlan(cfg, plan, opts);
}

module.exports = {
  cfListRecords,
  cfApplyPlan,
  cfValidate,
  buildPlan,
  namesMatch,
  normName,
  isIPv6Addr,
  recordTypeForIp,
  dnsTargetsFor,
  dnspodListRecords,
  dnspodApplyPlan,
  aliyunListRecords,
  aliyunApplyPlan,
  aliyunSign,
  listRecords,
  applyPlan,
  _fetchJson: fetchJson,
};
