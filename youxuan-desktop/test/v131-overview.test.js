/**
 * test/v131-overview.test.js — 桌面版 1.3.1：总览优选参数面板补齐 6 个输入（node:test）
 *
 * 网页版 v28 总览面板的 6 个输入（lossCapSel / minDlKeep / portFilterSel /
 * wJit / wLoss / wDlCap）照搬进桌面版总览面板，标签、默认值、选项与网页版一致；
 * 三处（总览面板 / 设置页 / 桌面版页）经 DS 桥接互为镜像。
 * 被测函数从交付文件 renderer/index.html 里原样抽出（与 v25-sync.test.js 同款抽取法）。
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const HTML_PATH = path.join(ROOT, "renderer", "index.html");
/* 网页版部署文件的路径：默认取本仓 youxuan/index.html（CI 与本机都成立）。
   以前写死作者本机 /home/hatch/workspace/hymhidns-deploy 的绝对路径，
   除作者机器以外一律 ENOENT；要验别的部署产物时用 WEB_PATH 环境变量覆盖。 */
const WEB_PATH = process.env.WEB_PATH || path.join(__dirname, "..", "..", "youxuan", "index.html");

function extractFunction(src, name) {
  const re = new RegExp("function " + name + "\\s*\\(");
  const m = re.exec(src);
  assert.ok(m, "function " + name + " not found in renderer");
  let i = src.indexOf("{", m.index);
  assert.ok(i >= 0, "no body for " + name);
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

const html = fs.readFileSync(HTML_PATH, "utf8");
const web = fs.readFileSync(WEB_PATH, "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

/* ---------- 1. 面板 HTML 与网页版 v28 逐字一致 ---------- */

const FIELDS = [
  { id: "lossCapSel", label: "丢包率上限" },
  { id: "minDlKeep", label: "保留最低下载（Mbps，空 = 不限）" },
  { id: "portFilterSel", label: "测速端口过滤" },
  { id: "wJit", label: "抖动权重（默认 0.5）" },
  { id: "wLoss", label: "丢包权重 ms/%（默认 8）" },
  { id: "wDlCap", label: "下载加分封顶 ms（默认 80）" },
];

test("1.3.1 总览面板 6 个输入与网页版 v28 逐字一致、顺序一致、排在现有参数后面", () => {
  // 每个输入的整段 field HTML 在网页版里原样存在，且桌面版里也原样存在
  for (const f of FIELDS) {
    const re = new RegExp('<div class="field"><label for="' + f.id + '">[\\s\\S]*?</div>');
    const webM = web.match(re);
    assert.ok(webM, "web v28 missing field " + f.id);
    assert.ok(html.includes(webM[0]), "desktop overview missing web-identical field " + f.id + ": " + webM[0].slice(0, 80));
  }
  // 顺序：latCap < lossCapSel < minDlKeep < portFilterSel < wJit < wLoss < wDlCap < rangeSpec
  const order = ["latCap", "lossCapSel", "minDlKeep", "portFilterSel", "wJit", "wLoss", "wDlCap", "rangeSpec"];
  const pos = order.map((id) => html.indexOf('id="' + id + '"'));
  pos.forEach((p, i) => assert.ok(p >= 0, "missing id " + order[i]));
  for (let i = 1; i < pos.length; i++) assert.ok(pos[i] > pos[i - 1], "order wrong: " + order[i - 1] + " should precede " + order[i]);
  // 默认值：lossCap 15 选中、portFilter 443 选中、权重 0.5/8/80、minDlKeep 空（placeholder 不限）
  assert.ok(html.includes('<option value="15" selected>15%</option>'), "lossCap default 15% not selected");
  /* 1.3.6：端口从“预过滤”改成“逐条解析探测端口”，选项文案跟着改成“探测端口”口径 */
  assert.ok(html.includes('<option value="443" selected>443</option>'), "portFilter default 443 not selected");
  assert.ok(html.includes('<input type="number" id="wJit" value="0.5"'), "wJit default 0.5");
  assert.ok(html.includes('<input type="number" id="wLoss" value="8"'), "wLoss default 8");
  assert.ok(html.includes('<input type="number" id="wDlCap" value="80"'), "wDlCap default 80");
});

/* ---------- 2. 镜像同步逻辑（vm 沙箱） ---------- */

function loadRenderer() {
  const names = [
    "clampWeight", "scoreWeights", "setScoreWeights",
    "portFilterVal", "setPortFilter",
    "lossCapVal", "minDlKeepVal",
    "__yxDesktopKeepSettings", "setSelectValue", "syncOverviewParams",
  ];
  const pieces = names.map((n) => extractFunction(script, n));
  const varDecls = ["SCORE_W_DEFAULT", "webWeights", "webPortFilter"].map((n) => {
    const m = script.match(new RegExp("var " + n + "=[^;]*;"));
    assert.ok(m, "var " + n + " not found in renderer");
    return m[0];
  });
  const els = {
    lossCapSel: { value: "15", options: ["0", "5", "10", "15", "25", "50", "100"].map((v) => ({ value: v })) },
    minDlKeep: { value: "" },
    portFilterSel: { value: "443", options: ["0", "443", "8443", "2053", "2083", "2087", "2096", "80", "8880"].map((v) => ({ value: v })) },
    wJit: { value: "0.5" },
    wLoss: { value: "8" },
    wDlCap: { value: "80" },
  };
  const sandbox = {
    window: {},
    $: (id) => els[id] || null,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(varDecls.join("\n") + "\n" + pieces.join("\n"), sandbox);
  return { R: sandbox, els };
}

function setBridge(R, keep) {
  R.window.__yxDesktopKeep = keep ? () => keep : undefined;
  R.window.__yxDesktopSetWeights = undefined;
  R.window.__yxDesktopSetPortFilter = undefined;
}

test("1.3.1 syncOverviewParams：有 DS 桥接时按 DS 回填总览 6 个输入", () => {
  const { R, els } = loadRenderer();
  setBridge(R, { lossCap: 25, minDl: 10, allow: "", block: "", wJit: 1, wLoss: 2, wDlCap: 30, portFilter: 2053 });
  R.syncOverviewParams();
  assert.equal(els.lossCapSel.value, "25");
  assert.equal(els.minDlKeep.value, "10");
  assert.equal(els.portFilterSel.value, "2053");
  assert.equal(els.wJit.value, 1);
  assert.equal(els.wLoss.value, 2);
  assert.equal(els.wDlCap.value, 30);
});

test("1.3.1 syncOverviewParams：DS 默认值下总览显示默认值（行为与改前一致）", () => {
  const { R, els } = loadRenderer();
  setBridge(R, { lossCap: 15, minDl: 0, allow: "", block: "", wJit: 0.5, wLoss: 8, wDlCap: 80, portFilter: 443 });
  R.syncOverviewParams();
  assert.equal(els.lossCapSel.value, "15");
  assert.equal(els.minDlKeep.value, ""); // minDl 0 = 不限，输入框留空
  assert.equal(els.portFilterSel.value, "443");
  assert.equal(els.wJit.value, 0.5);
  assert.equal(els.wLoss.value, 8);
  assert.equal(els.wDlCap.value, 80);
});

test("1.3.1 syncOverviewParams：lossCap 0（不限）/ minDl 0 时输入框正确显示", () => {
  const { R, els } = loadRenderer();
  setBridge(R, { lossCap: 0, minDl: 0, allow: "", block: "", wJit: 0.5, wLoss: 8, wDlCap: 80, portFilter: 0 });
  R.syncOverviewParams();
  assert.equal(els.lossCapSel.value, "0");
  assert.equal(els.minDlKeep.value, "");
  assert.equal(els.portFilterSel.value, "0");
});

test("1.3.1 setScoreWeights/setPortFilter 纯浏览器回退：写 webWeights 的同时回填总览 DOM", () => {
  const { R, els } = loadRenderer();
  setBridge(R, null); // 没有桥接
  R.setScoreWeights({ jit: 1.2 });
  assert.equal(els.wJit.value, 1.2);
  assert.equal(els.wLoss.value, 8); // 未改的权重保持
  R.setPortFilter(8443);
  assert.equal(els.portFilterSel.value, "8443");
  // 回填后取值函数读到新值
  assert.equal(R.scoreWeights().jit, 1.2);
  assert.equal(R.portFilterVal(), 8443);
});

/* ---------- 3. desktop.js 桥接与两份副本一致 ---------- */

test("1.3.1 desktop.js 有 lossCap/minDl 桥接 + 总览回填钩子，两份副本一致", () => {
  const a = fs.readFileSync(path.join(ROOT, "desktop.js"), "utf8");
  const b = fs.readFileSync(path.join(ROOT, "renderer", "desktop.js"), "utf8");
  assert.equal(a, b, "desktop.js 与 renderer/desktop.js 不一致");
  for (const needle of [
    "window.__yxDesktopSetLossCap",
    "window.__yxDesktopSetMinDl",
    "window.__yxSyncOverviewParams",
    "DS.lossCap = Math.min(100, Math.max(0, n))",
    "DS.minDl = Math.max(0, n)",
  ]) assert.ok(a.includes(needle), "desktop.js missing: " + needle);
  // 根目录 index.html 与渲染器一致（历史做法：两份保持同步）
  assert.equal(
    fs.readFileSync(path.join(ROOT, "index.html"), "utf8"),
    html,
    "index.html 与 renderer/index.html 不一致"
  );
});
