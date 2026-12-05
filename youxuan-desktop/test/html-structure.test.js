/**
 * test/html-structure.test.js — 交付文件结构与副本一致性（node:test）
 *
 * 为什么专门测这个：1.3.5 之前 #view-overview 早闭合多了一个 </div>，
 * 后面几个页面被包进了错误的容器里，整站串页（提交 9aaeeca 修的）。
 * 单元测试都还是绿的，因为函数抽取不受 HTML 结构影响——所以这里用
 * 一个真正的标签配对检查兜住：谁再多写/少写一个 div，这个测试立刻红。
 *
 * 检查对象：
 *   youxuan-desktop/renderer/index.html（桌面版/安卓共用渲染器）
 *   youxuan-desktop/index.html（同源副本，必须逐字节一致）
 *   youxuan/index.html（网页版静态版）
 * 另外验证三份文件的行内 <script> 都能被 V8 解析（语法错不该等到打包才发现）。
 *
 * 网页版路径默认取仓库布局 youxuan/index.html（与 v131/v135 测试一致）；
 * 本机工作区布局不同时用 WEB_PATH 环境变量覆盖，例如：
 *   WEB_PATH=/home/hatch/workspace/hymhidns-deploy/youxuan/index.html npm test
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const RENDERER = path.join(ROOT, "renderer", "index.html");
const ROOT_HTML = path.join(ROOT, "index.html");
const DESKTOP_JS = path.join(ROOT, "desktop.js");
const RENDERER_JS = path.join(ROOT, "renderer", "desktop.js");
const WEB_HTML = process.env.WEB_PATH || path.join(ROOT, "..", "youxuan", "index.html");

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

/** 去掉 script/style/注释内容——里面的 '<div ...' 是 JS 字符串，不是标签 */
function stripNonMarkup(html) {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
}

/**
 * 逐标签配对检查 + 页面容器（class 里带 view）不得嵌套。
 * 返回 { errors:[], views:[] }。
 */
function checkMarkup(html) {
  const src = stripNonMarkup(html);
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*?)(\/?)>/g;
  const stack = [];
  const errors = [];
  const views = [];
  const openViews = [];
  let m;
  while ((m = re.exec(src))) {
    const closing = m[1] === "/";
    const name = m[2].toLowerCase();
    const attrs = m[3] || "";
    const selfClose = m[4] === "/";
    if (VOID_TAGS.has(name)) continue;
    if (selfClose) continue;
    if (!closing) {
      const isView = name === "div" && /class\s*=\s*"[^"]*\bview\b/.test(attrs);
      const idm = /id\s*=\s*"([^"]+)"/.exec(attrs);
      stack.push({ name, isView, id: idm ? idm[1] : null });
      if (isView) {
        if (openViews.length) {
          errors.push("页面容器没闭合就开了下一个（串页）：" + openViews[openViews.length - 1].id + " → " + (idm ? idm[1] : "?"));
        }
        const rec = { id: idm ? idm[1] : null, depth: stack.length };
        openViews.push(rec);
        views.push(rec);
      }
    } else {
      const top = stack.pop();
      if (!top) {
        errors.push("多余的结束标签 </" + name + ">");
        continue;
      }
      if (top.name !== name) {
        errors.push("标签没配对：期望 </" + top.name + ">，实际 </" + name + ">");
      }
      if (top.isView && openViews.length && openViews[openViews.length - 1].depth === stack.length + 1) {
        openViews.pop();
      }
    }
  }
  for (const left of stack) {
    errors.push("没有闭合的 <" + left.name + ">" + (left.id ? " id=" + left.id : ""));
  }
  return { errors, views };
}

function inlineScripts(html) {
  const out = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

for (const [label, file] of [["桌面版渲染器", RENDERER], ["网页版", WEB_HTML]]) {
  test("HTML 结构： " + label + " 标签全部配对，页面容器不串页", () => {
    const html = fs.readFileSync(file, "utf8");
    const { errors, views } = checkMarkup(html);
    assert.deepEqual(errors, [], label + " 结构错误：\n" + errors.join("\n"));
    /* 八个主页面容器必须都在（桌面版多一个 view-desktop） */
    const ids = views.map((v) => v.id);
    for (const need of ["view-overview", "view-sources", "view-proxy", "view-ranking", "view-export", "view-history", "view-assets", "view-settings"]) {
      assert.ok(ids.indexOf(need) >= 0, label + " 缺页面容器 #" + need);
    }
  });

  test("HTML 结构： " + label + " 行内脚本能被 V8 解析（语法错不留到打包）", () => {
    const html = fs.readFileSync(file, "utf8");
    const scripts = inlineScripts(html);
    assert.ok(scripts.length >= 1, label + " 没有行内脚本？");
    scripts.forEach((code, i) => {
      assert.doesNotThrow(() => new vm.Script(code, { filename: label + "#script" + i }), label + " 第 " + (i + 1) + " 段脚本语法错误");
    });
  });
}

test("两份副本：renderer/index.html 与 index.html 逐字节一致", () => {
  assert.equal(fs.readFileSync(RENDERER, "utf8"), fs.readFileSync(ROOT_HTML, "utf8"));
});

test("两份副本：renderer/desktop.js 与 desktop.js 逐字节一致", () => {
  assert.equal(fs.readFileSync(RENDERER_JS, "utf8"), fs.readFileSync(DESKTOP_JS, "utf8"));
});

test("去程路由：桌面版接了原生桥接，网页版没有任何桌面专属桥接调用", () => {
  const renderer = fs.readFileSync(RENDERER, "utf8");
  const desktop = fs.readFileSync(RENDERER_JS, "utf8");
  const web = fs.readFileSync(WEB_HTML, "utf8");
  assert.ok(renderer.includes('id="yxRouteBar"'), "桌面版渲染器缺去程路由面板");
  assert.ok(renderer.includes('id="yxRouteTopBtn"'), "桌面版渲染器缺一键验 Top N 按钮");
  assert.ok(renderer.includes("data-route"), "结果行缺「验路由」入口");
  assert.ok(desktop.includes("NATIVE.routeTrace"), "desktop.js 没接 routeTrace");
  assert.ok(desktop.includes("去程"), "desktop.js 没写明去程");
  assert.ok(!web.includes("youxuanNative"), "网页版不应依赖原生桥接");
  assert.ok(!web.includes("__yxTraceRoute"), "网页版不应有路由追踪入口");
});

test("去程路由：preload / 主进程 / 打包清单三处接线齐全", () => {
  const preload = fs.readFileSync(path.join(ROOT, "preload.js"), "utf8");
  const main = fs.readFileSync(path.join(ROOT, "main.js"), "utf8");
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const desktop = fs.readFileSync(RENDERER_JS, "utf8");
  assert.ok(preload.includes('routeTrace: (target, opts) => ipcRenderer.invoke("native:routeTrace"'),
    "preload 没暴露 routeTrace");
  assert.ok(main.includes('ipcMain.handle("native:routeTrace"'), "主进程没注册 native:routeTrace");
  assert.ok(main.includes("probe.traceRoute"), "主进程没走 probe.traceRoute");
  assert.ok(pkg.build.files.indexOf("netroute.js") >= 0, "打包清单缺 netroute.js（打出来的 exe 会启动即崩）");
  assert.ok(desktop.includes("yxRouteTopN"), "desktop.js 没接 Top N 输入");
  assert.ok(desktop.includes("lookupBudgetMs"), "desktop.js 没传在线查询预算");
  assert.ok(desktop.includes("keptResults()"), "Top N 应取当前保留名单");
});
