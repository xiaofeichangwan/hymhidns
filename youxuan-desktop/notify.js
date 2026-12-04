/**
 * notify.js — Telegram Bot 通知（原创代码，无第三方依赖）
 *
 * 跑完优选后把结果摘要发到 Telegram。默认关闭，只有用户在桌面版设置里
 * 填了 Bot Token 与 Chat ID 并打开开关才会发。
 * 支持自定义 API 地址（自建反代或 Bot API 网关），默认 https://api.telegram.org。
 * Bot Token 只存在用户本机应用数据里，由调用方传入，本文件不保存、不打印。
 */
"use strict";

function defaultApiBase() {
  return "https://api.telegram.org";
}

async function sendTelegram(cfg, text, opts) {
  const impl = (opts && opts.fetchImpl) || fetch;
  const token = (cfg.telegramBotToken || "").trim();
  const chatId = String(cfg.telegramChatId || "").trim();
  if (!token || !chatId) return { ok: false, error: "missing-config" };
  const base = ((cfg.telegramApiBaseUrl || "").trim() || defaultApiBase()).replace(/\/+$/, "");
  /* B4：15–30s 超时（默认 20s，可由 opts.timeoutMs 覆盖），API 挂起不再让 IPC 永远 pending */
  const timeoutMs = (opts && typeof opts.timeoutMs === "number" && isFinite(opts.timeoutMs) && opts.timeoutMs > 0) ? opts.timeoutMs : 20000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, timeoutMs);
  let res;
  try {
    res = await impl(base + "/bot" + token + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: String(text || "") }),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    return { ok: false, error: "network-error:" + (e && e.message ? e.message : "unknown") };
  }
  clearTimeout(timer);
  let data = null;
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok || !data || data.ok !== true) {
    return { ok: false, error: "telegram-send-failed:" + res.status, detail: data && data.description ? data.description : null };
  }
  return { ok: true, messageId: data.result && data.result.message_id };
}

/** 优选完成后的摘要文本（纯文本，不含任何密钥） */
function runSummaryText(summary) {
  const s = summary || {};
  const lines = ["在线优选完成"];
  if (s.total != null) lines.push("候选 " + s.total + " 个 · 存活 " + (s.alive != null ? s.alive : "—") + " 个 · 保留 " + (s.kept != null ? s.kept : "—") + " 个");
  if (Array.isArray(s.top) && s.top.length) {
    lines.push("最快：");
    s.top.slice(0, 5).forEach((t, i) => {
      lines.push((i + 1) + ". " + t.ip + " " + (t.avg != null ? t.avg + "ms" : "—") + (t.region ? " " + t.region : ""));
    });
  }
  if (s.pushed) lines.push("DNS 已推送：" + s.pushed);
  if (s.note) lines.push(s.note);
  return lines.join("\n");
}

module.exports = { sendTelegram, runSummaryText, defaultApiBase };
