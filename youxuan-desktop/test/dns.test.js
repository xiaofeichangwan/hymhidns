/**
 * test/dns.test.js — DNS 推送模块的测试（node:test）
 *
 * buildPlan 是纯函数直接测；Cloudflare / DNSPod / Telegram 用注入的
 * mock fetch 测，不发真实请求；阿里云签名只测确定性（不测真实接口）。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const dns = require("../dns");
const notify = require("../notify");

/* ---------- buildPlan（纯函数） ---------- */

test("buildPlan: 不存在 -> create，已存在内容相同 -> noop，内容不同 -> update", () => {
  const records = [
    { id: "1", type: "A", name: "yx.example.com", content: "1.1.1.1" },
    { id: "2", type: "A", name: "ct.yx.example.com", content: "2.2.2.2" },
  ];
  const targets = [
    { name: "yx.example.com", type: "A", content: "1.1.1.1" },
    { name: "ct.yx.example.com", type: "A", content: "3.3.3.3" },
    { name: "cm.yx.example.com", type: "A", content: "4.4.4.4" },
  ];
  const plan = dns.buildPlan(records, targets);
  assert.equal(plan.length, 3);
  assert.equal(plan[0].action, "noop");
  assert.equal(plan[1].action, "update");
  assert.equal(plan[1].existing.id, "2");
  assert.equal(plan[2].action, "create");
  assert.equal(plan[2].existing, null);
});

test("buildPlan: 空记录全是 create；空目标是空计划", () => {
  assert.deepEqual(dns.buildPlan([], [{ name: "a", type: "A", content: "1.2.3.4" }]).map((p) => p.action), ["create"]);
  assert.deepEqual(dns.buildPlan([{ id: "1", type: "A", name: "a", content: "1.2.3.4" }], []), []);
});

test("buildPlan: A 与 AAAA 按类型区分", () => {
  const records = [{ id: "1", type: "A", name: "yx.example.com", content: "1.1.1.1" }];
  const plan = dns.buildPlan(records, [{ name: "yx.example.com", type: "AAAA", content: "2001:db8::1" }]);
  assert.equal(plan[0].action, "create");
});

/* ---------- mock fetch ---------- */

function mockFetch(routes) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    for (const r of routes) {
      if (r.match(url, options)) return r.respond(url, options);
    }
    return { ok: false, status: 404, text: async () => "not found" };
  };
  impl.calls = calls;
  return impl;
}

function jsonResponse(obj, status) {
  return { ok: status >= 200 && status < 300, status, json: async () => obj, text: async () => JSON.stringify(obj) };
}

/* ---------- Cloudflare ---------- */

test("cfListRecords: A + AAAA 各拉一次并合并", async () => {
  const impl = mockFetch([
    {
      match: (u) => u.includes("type=A&"),
      respond: () => jsonResponse({ success: true, result: [{ id: "a1", type: "A", name: "yx.example.com", content: "1.1.1.1", ttl: 60, proxied: false }] }, 200),
    },
    {
      match: (u) => u.includes("type=AAAA&"),
      respond: () => jsonResponse({ success: true, result: [] }, 200),
    },
  ]);
  const r = await dns.cfListRecords({ token: "tok", zoneId: "zone", recordName: "yx.example.com" }, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.records.length, 1);
  assert.equal(r.records[0].content, "1.1.1.1");
  assert.equal(impl.calls.length, 2);
  assert.ok(impl.calls[0].options.headers.Authorization === "Bearer tok");
});

test("cfListRecords: 缺配置直接返回 missing-config，不发请求", async () => {
  const impl = mockFetch([]);
  const r = await dns.cfListRecords({ token: "", zoneId: "", recordName: "" }, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.error, "missing-config");
  assert.equal(impl.calls.length, 0);
});

test("cfApplyPlan: update 走 PUT，create 走 POST，noop 跳过", async () => {
  const impl = mockFetch([
    {
      match: (u, o) => o.method === "PUT",
      respond: () => jsonResponse({ success: true, result: { id: "a1" } }, 200),
    },
    {
      match: (u, o) => o.method === "POST",
      respond: () => jsonResponse({ success: true, result: { id: "a2" } }, 200),
    },
  ]);
  const plan = [
    { action: "update", target: { type: "A", name: "yx.example.com", content: "2.2.2.2", ttl: 60, proxied: false }, existing: { id: "a1" } },
    { action: "create", target: { type: "A", name: "cm.yx.example.com", content: "2.2.2.2", ttl: 60, proxied: false }, existing: null },
    { action: "noop", target: { type: "A", name: "ct.yx.example.com", content: "2.2.2.2" }, existing: { id: "a3" } },
  ];
  const r = await dns.cfApplyPlan({ token: "tok", zoneId: "zone" }, plan, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.applied.length, 3);
  assert.equal(impl.calls.length, 2); // noop 不发请求
  assert.equal(impl.calls[0].options.method, "PUT");
  assert.equal(impl.calls[1].options.method, "POST");
  const putBody = JSON.parse(impl.calls[0].options.body);
  assert.equal(putBody.content, "2.2.2.2");
});

test("cfApplyPlan: 一条失败不再中断后面的目标；全失败是 ok:false、half:false", async () => {
  const impl = mockFetch([
    {
      match: () => true,
      respond: () => jsonResponse({ success: false, errors: [{ message: "bad" }] }, 400),
    },
  ]);
  const plan = [
    { action: "update", target: { type: "A", name: "yx.example.com", content: "2.2.2.2" }, existing: { id: "a1" } },
    { action: "create", target: { type: "A", name: "cm.yx.example.com", content: "2.2.2.2" }, existing: null },
  ];
  const r = await dns.cfApplyPlan({ token: "tok", zoneId: "zone" }, plan, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.half, false, "一条都没写成不算半成功");
  assert.equal(r.applied.length, 0);
  assert.equal(r.failed.length, 2, "后面的目标也要尝试（1.3.16 起不再一条失败就停）");
  assert.equal(impl.calls.length, 2);
});

test("cfApplyPlan: 前一条成功、后一条失败 → half:true（🟡 半成功）", async () => {
  let n = 0;
  const impl = mockFetch([
    {
      match: () => true,
      respond: () => (++n === 1
        ? jsonResponse({ success: true, result: { id: "a1" } }, 200)
        : jsonResponse({ success: false, errors: [{ message: "bad" }] }, 400)),
    },
  ]);
  const plan = [
    { action: "update", target: { type: "A", name: "yx.example.com", content: "2.2.2.2" }, existing: { id: "a1" } },
    { action: "create", target: { type: "A", name: "cm.yx.example.com", content: "2.2.2.2" }, existing: null },
  ];
  const r = await dns.cfApplyPlan({ token: "tok", zoneId: "zone" }, plan, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.half, true, "有写入也有失败就是半成功");
  assert.equal(r.applied.length, 1);
  assert.equal(r.applied[0].result, "ok");
  assert.equal(r.failed.length, 1);
  assert.ok(r.error.includes("cf-apply-failed"));
});

test("cfApplyPlan: 只有 noop 没有写入时失败不算半成功", async () => {
  const impl = mockFetch([
    { match: () => true, respond: () => jsonResponse({ success: false, errors: [{ message: "bad" }] }, 400) },
  ]);
  const plan = [
    { action: "noop", target: { type: "A", name: "yx.example.com", content: "2.2.2.2" }, existing: { id: "a1" } },
    { action: "create", target: { type: "A", name: "cm.yx.example.com", content: "2.2.2.2" }, existing: null },
  ];
  const r = await dns.cfApplyPlan({ token: "tok", zoneId: "zone" }, plan, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.half, false);
  assert.equal(r.applied.length, 1, "noop 条目仍在 applied 里");
  assert.equal(r.failed.length, 1);
});

test("cfValidate: success=true 通过", async () => {
  const impl = mockFetch([
    { match: () => true, respond: () => jsonResponse({ success: true, result: { name: "example.com" } }, 200) },
  ]);
  const r = await dns.cfValidate({ token: "tok", zoneId: "zone" }, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.zoneName, "example.com");
});

/* ---------- DNSPod ---------- */

test("dnspodListRecords: 解析 records 列表", async () => {
  const impl = mockFetch([
    {
      match: (u) => u === "https://dnsapi.cn/Record.List",
      respond: () => jsonResponse({ status: { code: "1" }, records: [{ id: "11", type: "A", name: "yx", value: "1.1.1.1", ttl: "600" }] }, 200),
    },
  ]);
  const r = await dns.dnspodListRecords({ dnspodToken: "id,token", dnspodDomain: "example.com", recordName: "yx" }, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.records[0].name, "yx.example.com");
  assert.equal(r.records[0].content, "1.1.1.1");
});

/* ---------- 阿里云签名 ---------- */

test("aliyunSign: 同输入同签名，不同密钥不同签名", () => {
  const params = { Action: "DescribeDomainRecords", DomainName: "example.com", Format: "JSON" };
  const s1 = dns.aliyunSign(params, "secret1");
  const s2 = dns.aliyunSign(params, "secret1");
  const s3 = dns.aliyunSign(params, "secret2");
  assert.equal(s1, s2);
  assert.notEqual(s1, s3);
  assert.equal(typeof s1, "string");
  assert.ok(s1.length > 10);
});

/* ---------- Telegram ---------- */

test("runSummaryText: 摘要文本包含关键数字，不含密钥", () => {
  const text = notify.runSummaryText({
    total: 499, alive: 141, kept: 20,
    top: [{ ip: "1.2.3.4", avg: 210, region: "JP" }, { ip: "5.6.7.8", avg: 218, region: "JP" }],
  });
  assert.ok(text.includes("499"));
  assert.ok(text.includes("141"));
  assert.ok(text.includes("1.2.3.4"));
  assert.ok(text.includes("210ms"));
  assert.ok(!text.toLowerCase().includes("token"));
});

test("sendTelegram: 成功返回 messageId；缺配置不发请求", async () => {
  const impl = mockFetch([
    {
      match: (u) => u.includes("/sendMessage"),
      respond: () => jsonResponse({ ok: true, result: { message_id: 42 } }, 200),
    },
  ]);
  const ok = await notify.sendTelegram({ telegramBotToken: "t", telegramChatId: "123" }, "hi", { fetchImpl: impl });
  assert.equal(ok.ok, true);
  assert.equal(ok.messageId, 42);
  const body = JSON.parse(impl.calls[0].options.body);
  assert.equal(body.chat_id, "123");
  assert.equal(body.text, "hi");

  const impl2 = mockFetch([]);
  const bad = await notify.sendTelegram({ telegramBotToken: "", telegramChatId: "" }, "hi", { fetchImpl: impl2 });
  assert.equal(bad.ok, false);
  assert.equal(impl2.calls.length, 0);
});

test("sendTelegram: API 返回 ok:false 时报错", async () => {
  const impl = mockFetch([
    {
      match: () => true,
      respond: () => jsonResponse({ ok: false, description: "Forbidden: bot was blocked" }, 403),
    },
  ]);
  const r = await notify.sendTelegram({ telegramBotToken: "t", telegramChatId: "123" }, "hi", { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.ok(r.error.includes("403"));
});
