/**
 * main.js — 在线优选桌面版（Electron 主进程，原创代码）
 *
 * 窗口 + 菜单 + 设置存储 + 全部 IPC。
 * 探测逻辑在 probe.js，DNS 推送在 dns.js，Telegram 通知在 notify.js。
 * 密钥（Cloudflare Token、DNSPod Token、阿里云 Key/Secret、Telegram Bot Token）
 * 只存在本机 userData 目录的 desktop-settings.json 里，不写进聊天记录、
 * 不写进任何会分享的文件。
 */
"use strict";

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, net } = require("electron");
const path = require("path");
const fs = require("fs");

const probe = require("./probe");
const proxycheck = require("./proxycheck");
const dns = require("./dns");
const notify = require("./notify");
const updater = require("./updater");
const webdav = require("./webdav");
const attrib = require("./attrib");

const APP_NAME = "在线优选桌面版";

/* ================= 设置存储（本机 userData/desktop-settings.json） ================= */

function settingsPath() {
  return path.join(app.getPath("userData"), "desktop-settings.json");
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(settingsPath(), "utf8");
    const d = JSON.parse(raw);
    return d && typeof d === "object" ? d : {};
  } catch (e) {
    return {};
  }
}

function saveSettings(obj) {
  const dir = app.getPath("userData");
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  fs.writeFileSync(settingsPath(), JSON.stringify(obj, null, 2), "utf8");
  return obj;
}

function getSettings() {
  return loadSettings();
}

function setSettings(patch) {
  const cur = loadSettings();
  const next = { ...cur, ...(patch && typeof patch === "object" ? patch : {}) };
  return saveSettings(next);
}

/* ================= 窗口 ================= */

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));
  mainWindow.on("closed", () => { mainWindow = null; });
  console.log("[youxuan] window created, loading renderer");
  mainWindow.webContents.on("did-finish-load", () => {
    console.log("[youxuan] renderer loaded");
    if (process.env.YX_SMOKE) runSmokeCheck();
  });
  mainWindow.webContents.on("console-message", (_e, level, message, line, sourceId) => {
    if (level >= 2) console.log("[youxuan] renderer console[" + level + "]: " + message + " (" + sourceId + ":" + line + ")");
  });
}

/**
 * YX_SMOKE=1 自检（开发用，环境变量触发）：窗口加载完后在渲染器里检查
 * 桥接是否存在、桌面版标签是否建好、IPC 探测能否走通（对本机监听端口），
 * 然后退出。正常使用不触发。
 */
async function runSmokeCheck() {
  // 在 443 上起一个本机 TLS 服务器（自签证书，测速专用），让桥接的 probe
  // 走完整成功路径；443 占不上就只测失败路径（IPC 往返仍然可验证）。
  const tls = require("tls");
  const fs = require("fs");
  const path = require("path");
  const TRACE = "fl=1\nip=127.0.0.1\ncolo=LOCAL\nloc=CN\ntls=TLSv1.3\nhttp=http/1.1\n";
  let server = null;
  try {
    /* 1.3.7：自签证书对不再放仓库（test/fixtures/key.pem 已删），改成运行时用 openssl
       生成。test/ 目录不进安装包，所以在打好的 exe 里这段会 require 失败——自测只
       跑本地 checkout，拿不到证书就跳过 443 成功路径，IPC 往返照样验证。 */
    const pair = require(path.join(__dirname, "test", "fixtures", "tls")).selfSignedPair();
    const key = pair.key;
    const cert = pair.cert;
    server = tls.createServer({ key, cert }, (sock) => {
      let buf = Buffer.alloc(0);
      sock.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        if (buf.toString("utf8").indexOf("\r\n\r\n") < 0) return;
        const body = Buffer.from(TRACE);
        sock.end("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n" + body);
      });
    });
    await new Promise((res, rej) => { server.once("error", rej); server.listen(443, "127.0.0.1", res); });
    console.log("[youxuan] smoke: local TLS server on 127.0.0.1:443");
  } catch (e) {
    console.log("[youxuan] smoke: no local 443 server (" + e.message + "), success path skipped");
    server = null;
  }
  try {
    const shape = await mainWindow.webContents.executeJavaScript(
      "JSON.stringify({ native: typeof window.youxuanNative, probe: typeof (window.youxuanNative && window.youxuanNative.probe), platform: window.youxuanNative && window.youxuanNative.platform, desktopTab: !!document.getElementById('view-desktop'), desktopNav: !!document.querySelector('[data-nav=\"desktop\"]'), getProxyStatus: typeof (window.youxuanNative && window.youxuanNative.getProxyStatus), confirmProxyRun: typeof (window.youxuanNative && window.youxuanNative.confirmProxyRun), proxyBadge: !!document.getElementById('yxProxyBadge') })"
    );
    console.log("[youxuan] smoke bridge: " + shape);
    /* 1.3.7：并发 / 停止 / 狩猎辅助 / rule C 接线在真实渲染器里也要在 */
    try {
      const routeShape = await mainWindow.webContents.executeJavaScript(
        "JSON.stringify({ hunt: typeof (window.__yxHunt && window.__yxHunt.runPool), "
        + "conc:(document.getElementById('yxRouteConc')||{}).value, topN:(document.getElementById('yxRouteTopN')||{}).max, "
        + "stop:!!document.getElementById('yxRouteStopBtn'), preset:!!document.getElementById('yxHuntPresetBtn'), "
        + "csv:!!document.getElementById('yxHuntCsvBtn'), md:!!document.getElementById('yxHuntMdBtn'), "
        + "line:(document.getElementById('yxHuntLine')||{}).value, period:(document.getElementById('yxHuntPeriod')||{}).value, "
        + "ruleCBadge: typeof document.querySelector('.rulecbadge'), huntTable:!!document.getElementById('yxHuntTable'), "
        + "huntNew:!!document.getElementById('yxHuntNewBtn'), huntClear:!!document.getElementById('yxHuntClearBtn'), "
        + "huntCols:(document.querySelectorAll('#yxHuntTable thead th')||[]).length })"
      );
      console.log("[youxuan] smoke route/hunt wiring: " + routeShape);
    } catch (e) {
      console.log("[youxuan] smoke route/hunt check FAILED: " + e.message);
    }
    // v1.3.1：总览面板 6 个输入存在、默认值正确；改值写回 DS 并镜像到桌面版页，测完恢复默认
    try {
      await new Promise((r) => setTimeout(r, 800)); // 等 desktop.js 读回已保存的 DS
      const ov = await mainWindow.webContents.executeJavaScript(
        "(function(){ var ids=['lossCapSel','minDlKeep','portFilterSel','wJit','wLoss','wDlCap'];"
        + " var missing=ids.filter(function(id){ return !document.getElementById(id); });"
        + " var vals={}; ids.forEach(function(id){ var el=document.getElementById(id); vals[id]=el?el.value:null; });"
        + " return JSON.stringify({missing:missing, vals:vals}); })()"
      );
      console.log("[youxuan] smoke overview panel: " + ov);
      await mainWindow.webContents.executeJavaScript(
        "(function(){ var el=document.getElementById('lossCapSel'); el.value='25';"
        + " el.dispatchEvent(new Event('change',{bubbles:true}));"
        + " var md=document.getElementById('minDlKeep'); md.value='12.5';"
        + " md.dispatchEvent(new Event('input',{bubbles:true}));"
        + " md.dispatchEvent(new Event('change',{bubbles:true})); })()"
      );
      await new Promise((r) => setTimeout(r, 600)); // 等 saveDS 200ms 防抖
      const ov2 = await mainWindow.webContents.executeJavaScript(
        "JSON.stringify({ ds:(window.__yxDesktopKeep? window.__yxDesktopKeep() : null),"
        + " yxLossCap:(document.getElementById('yxLossCap')||{}).value,"
        + " yxMinDl:(document.getElementById('yxMinDl')||{}).value,"
        + " lossCapSel:(document.getElementById('lossCapSel')||{}).value,"
        + " minDlKeep:(document.getElementById('minDlKeep')||{}).value })"
      );
      console.log("[youxuan] smoke overview mirror: " + ov2);
      await mainWindow.webContents.executeJavaScript(
        "(function(){ var el=document.getElementById('lossCapSel'); el.value='15';"
        + " el.dispatchEvent(new Event('change',{bubbles:true}));"
        + " var md=document.getElementById('minDlKeep'); md.value='';"
        + " md.dispatchEvent(new Event('input',{bubbles:true}));"
        + " md.dispatchEvent(new Event('change',{bubbles:true})); })()"
      );
      await new Promise((r) => setTimeout(r, 600));
      console.log("[youxuan] smoke overview restored to defaults");
    } catch (e) {
      console.log("[youxuan] smoke overview check FAILED: " + e.message);
    }
    if (server) {
      const probeRes = await mainWindow.webContents.executeJavaScript(
        "window.youxuanNative.probe('127.0.0.1', 3000).then(r => JSON.stringify(r)).catch(e => JSON.stringify({error: String(e)}))"
      );
      console.log("[youxuan] smoke probe 127.0.0.1:443 => " + probeRes);
      await new Promise((res) => server.close(res));
      server = null;
    }
    const closedRes = await mainWindow.webContents.executeJavaScript(
      "window.youxuanNative.probe('127.0.0.1', 2000).then(r => JSON.stringify(r)).catch(e => JSON.stringify({error: String(e)}))"
    );
    console.log("[youxuan] smoke probe 127.0.0.1:443 after server closed => " + closedRes);

    // 更新检查自测：本机回环起一个清单服务器（新版 9.9.9 + 一个小文件），
    // 走真实 IPC 查更新、下载、验 SHA256；再用一个错哈希验证“对不上就拒绝且不留文件”。
    try {
      const crypto = require("crypto");
      const payload = Buffer.from("youxuan-smoke-update-payload");
      const goodHash = crypto.createHash("sha256").update(payload).digest("hex");
      const manifest = {
        app: "youxuan-desktop",
        windows: {
          version: "9.9.9",
          downloadUrl: "",
          sha256: goodHash,
          releaseNotes: "smoke test",
          minVersion: "1.0.0",
        },
      };
      const http = require("http");
      const updServer = http.createServer((req, res) => {
        if (req.url === "/updates.json") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(manifest));
        } else if (req.url === "/file.bin") {
          res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(payload.length) });
          res.end(payload);
        } else {
          res.writeHead(404);
          res.end();
        }
      });
      await new Promise((res, rej) => { updServer.once("error", rej); updServer.listen(0, "127.0.0.1", res); });
      const base = "http://127.0.0.1:" + updServer.address().port;
      manifest.windows.downloadUrl = base + "/file.bin";
      const checkRes = await mainWindow.webContents.executeJavaScript(
        "window.youxuanNative.checkUpdate('" + base + "/updates.json').then(r => JSON.stringify(r)).catch(e => JSON.stringify({error: String(e)}))"
      );
      console.log("[youxuan] smoke checkUpdate => " + checkRes);
      const dlRes = await mainWindow.webContents.executeJavaScript(
        "window.youxuanNative.downloadUpdate({downloadUrl: '" + base + "/file.bin', sha256: '" + goodHash + "', fileName: 'youxuan-smoke-update.bin'}).then(r => JSON.stringify(r)).catch(e => JSON.stringify({error: String(e)}))"
      );
      console.log("[youxuan] smoke downloadUpdate (good hash) => " + dlRes);
      try {
        const dl = JSON.parse(dlRes);
        if (dl && dl.ok && dl.path) {
          const got = fs.readFileSync(dl.path, "utf8");
          console.log("[youxuan] smoke downloaded file content matches: " + (got === "youxuan-smoke-update-payload"));
          fs.unlinkSync(dl.path); // 自测文件不留档
        }
      } catch (e) { console.log("[youxuan] smoke download verify read failed: " + e.message); }
      const badRes = await mainWindow.webContents.executeJavaScript(
        "window.youxuanNative.downloadUpdate({downloadUrl: '" + base + "/file.bin', sha256: '" + "0".repeat(64) + "', fileName: 'youxuan-smoke-bad.bin'}).then(r => JSON.stringify(r)).catch(e => JSON.stringify({error: String(e)}))"
      );
      console.log("[youxuan] smoke downloadUpdate (bad hash) => " + badRes);
      const badPath = path.join(app.getPath("userData"), "updates", "youxuan-smoke-bad.bin");
      console.log("[youxuan] smoke bad-hash file left behind: " + fs.existsSync(badPath) + " (must be false)");
      await new Promise((res) => updServer.close(res));
    } catch (e) {
      console.log("[youxuan] smoke update check FAILED: " + e.message);
    }
  } catch (e) {
    console.log("[youxuan] smoke FAILED: " + e.message);
  } finally {
    if (server) server.close();
    app.quit();
  }
}

function buildMenu() {
  const template = [
    {
      label: "文件",
      submenu: [
        { label: "重新加载", accelerator: "CmdOrCtrl+R", click: () => { if (mainWindow) mainWindow.reload(); } },
        { type: "separator" },
        { label: "退出", accelerator: "CmdOrCtrl+Q", click: () => app.quit() },
      ],
    },
    {
      label: "查看",
      submenu: [
        { label: "开发者工具", accelerator: "F12", click: () => { if (mainWindow) mainWindow.webContents.toggleDevTools(); } },
        { label: "放大", accelerator: "CmdOrCtrl+Plus", click: () => { if (mainWindow) mainWindow.webContents.setZoomLevel((mainWindow.webContents.getZoomLevel() || 0) + 0.5); } },
        { label: "缩小", accelerator: "CmdOrCtrl+-", click: () => { if (mainWindow) mainWindow.webContents.setZoomLevel((mainWindow.webContents.getZoomLevel() || 0) - 0.5); } },
      ],
    },
    {
      label: "帮助",
      submenu: [
        {
          label: "关于",
          click: () => {
            dialog.showMessageBox({
              type: "info",
              title: "关于",
              message: APP_NAME + " v" + app.getVersion(),
              detail: "Cloudflare IP 优选：真实 TCP 延迟、逐 IP 下载速度与丢包率。\n功能想法借鉴 CFST-GUI（GPL-3.0）与 MIKASA（CC BY-NC-ND 4.0），代码全部原创。",
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ================= IPC ================= */

function registerIpc() {
  // 一次原生探测：TCP 建连 + TLS 握手 + /cdn-cgi/trace
  // 1.3.6：opts.port 透传给 probe.probeOnce（逐端口探测）；不传按 443
  ipcMain.handle("native:probe", async (_e, ip, timeoutMs, opts) => {
    if (typeof ip !== "string" || !ip) return { ok: false, error: "bad-ip" };
    try {
      const o = opts || {};
      return await probe.probeOnce(ip, { timeoutMs: timeoutMs || 3000, port: o.port });
    } catch (e) {
      return { ok: false, error: "probe-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // 逐 IP 下载测速（Range 分片，失败回退完整 GET）
  ipcMain.handle("native:download", async (_e, ip, opts) => {
    if (typeof ip !== "string" || !ip) return { ok: false, error: "bad-ip" };
    try {
      const o = opts || {};
      /* 429 轮换日志要能实时进界面：主进程把 onLog 转成 IPC 事件（1.3.17）。 */
      o.onLog = (msg) => {
        try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("native:downloadLog", msg); } catch (e) { /* ignore */ }
      };
      return await probe.downloadOnce(ip, o);
    } catch (e) {
      return { ok: false, error: "download-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // WS 握手探测（单个）：SNI=隧道域名、空 VLESS 头，不发真实 UUID；
  // 返回 {ok, code, ms, status, cfRay}，ok:null = 隧道问题（不是 IP 问题）
  ipcMain.handle("native:wsProbe", async (_e, ip, opts) => {
    if (typeof ip !== "string" || !ip) return { ok: false, code: "bad-ip", ms: 0, status: null, cfRay: null };
    try {
      const o = opts || {};
      return await probe.wsProbe(ip, { sni: o.sni, path: o.path, timeoutMs: o.timeoutMs, port: o.port });
    } catch (e) {
      return { ok: false, code: "probe-error", ms: 0, status: null, cfRay: null };
    }
  });

  // WS 握手探测（批量）：只对保留名单前 N 个做，并发≤5、启动间隔≥3s
  // （probe.js 里的 WS_PROBE_MAX_CONCURRENCY / WS_PROBE_START_INTERVAL_MS）；
  // 失败也不抛，逐项记 probe-error 后返回数组
  ipcMain.handle("native:wsProbeBatch", async (_e, ips, opts) => {
    if (!Array.isArray(ips)) return { ok: false, error: "bad-ips" };
    const list = ips.filter((ip) => typeof ip === "string" && ip).slice(0, 100);
    try {
      const o = opts || {};
      return await probe.wsProbeBatch(list, { sni: o.sni, path: o.path, timeoutMs: o.timeoutMs });
    } catch (e) {
      return list.map((ip) => ({ ip, ok: false, code: "probe-error", ms: 0, status: null, cfRay: null }));
    }
  });

  // 1.3.18：自定义 SNI / Host / path 探测（附加证据，不单独产出真 CF 标签）
  ipcMain.handle("native:sniProbe", async (_e, ip, opts) => {
    if (typeof ip !== "string" || !ip) return { ok: false, code: "bad-ip", status: null, cfRay: null, evidence: "additional" };
    try {
      const o = opts || {};
      return await probe.sniProbe(ip, { host: o.host, path: o.path, port: o.port, timeoutMs: o.timeoutMs });
    } catch (e) {
      return { ok: false, code: "probe-error", status: null, cfRay: null, evidence: "additional" };
    }
  });

  /* 1.3.18 离线归属（桌面 only）：ispip 国内跳归属 / BGP 起源 ASN 预筛 / ispip 自检。
     三层证据各自返回、各自展示；自检不写回归属证据。缓存目录放 userData，不进安装包。 */
  function attribDeps() {
    let dir = "";
    try { dir = path.join(app.getPath("userData"), "attrib-cache"); } catch (e) { dir = ""; }
    return dir ? { cacheDir: dir } : {};
  }
  ipcMain.handle("native:attribStatus", () => {
    try { return attrib.status(attribDeps()); } catch (e) { return { error: "attrib-status-error" }; }
  });
  ipcMain.handle("native:attribRefresh", async () => {
    try {
      const a = await attrib.loadIspip({ ...attribDeps(), force: true });
      const b = await attrib.loadBgp({ ...attribDeps(), force: true });
      return { ok: a.ok || b.ok, ispip: a.meta, bgp: b.meta, status: attrib.status(attribDeps()) };
    } catch (e) {
      return { ok: false, error: "attrib-refresh-error" };
    }
  });
  ipcMain.handle("native:attribOf", async (_e, ip) => {
    if (typeof ip !== "string" || !ip) return { ok: false, error: "bad-ip" };
    try { return await attrib.attribOf(ip, attribDeps()); } catch (e) { return { ok: false, error: "attrib-error" }; }
  });
  ipcMain.handle("native:attribPrescreen", async (_e, ips) => {
    if (!Array.isArray(ips)) return { ok: false, error: "bad-ips" };
    try { return await attrib.prescreen(ips, attribDeps()); } catch (e) { return { ok: false, error: "attrib-error" }; }
  });
  ipcMain.handle("native:attribSelfCheck", async () => {
    try { return await attrib.selfCheck(attribDeps()); } catch (e) { return { ok: false, layer: "self", error: "attrib-error" }; }
  });

  // 域名解析（系统 DNS）
  ipcMain.handle("native:resolve", async (_e, host) => {
    if (typeof host !== "string" || !host) return { ok: false, error: "bad-host" };
    try {
      return await probe.resolveHost(host);
    } catch (e) {
      return { ok: false, error: "resolve-error" };
    }
  });

  // 去程路由追踪：本机 → 目标 IP（traceroute 语义，不是回程）。
  // 有 nexttrace 就调它的命令行（--json），没有就用系统 tracert/traceroute，
  // 三网精品段按 ASN/网段兜底识别；在线 ASN 查询有总预算，超时返回未判定，
  // 绝不因为补标签把界面卡住。单次追踪限 45 秒、18 跳。
  // 1.3.10：opts.protocol = "icmp"（默认）| "tcp"；tcp 走 nexttrace --tcp -p 443，
  // 没装 nexttrace 直接报 tcp-needs-nexttrace，不偷偷降级成 ICMP。
  ipcMain.handle("native:routeTrace", async (_e, target, opts) => {
    if (typeof target !== "string" || !target) return { ok: false, error: "bad-target" };
    const o = opts || {};
    try {
      return await probe.traceRoute(target, {
        maxHops: o.maxHops,
        method: o.method,
        protocol: o.protocol,
        tcpPort: o.tcpPort,
        lookupBudgetMs: o.lookupBudgetMs,
        timeoutMs: o.timeoutMs,
      });
    } catch (e) {
      return { ok: false, error: "route-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // 打开文件对话框读文本文件（输入源：本地文件）
  ipcMain.handle("native:readTextFile", async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: "选择 IP 列表文件",
      filters: [{ name: "文本文件", extensions: ["txt", "csv", "json", "list"] }, { name: "全部文件", extensions: ["*"] }],
      properties: ["openFile"],
    });
    if (r.canceled || !r.filePaths.length) return { ok: false, cancelled: true };
    try {
      const text = fs.readFileSync(r.filePaths[0], "utf8");
      return { ok: true, name: path.basename(r.filePaths[0]), text };
    } catch (e) {
      return { ok: false, error: "read-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // 保存对话框写文本文件（导出 / 配置导出）
  ipcMain.handle("native:saveTextFile", async (_e, filename, text) => {
    const r = await dialog.showSaveDialog(mainWindow, {
      title: "保存文件",
      defaultPath: (typeof filename === "string" && filename) || "youxuan.txt",
      filters: [{ name: "文本文件", extensions: ["txt", "csv", "json"] }, { name: "全部文件", extensions: ["*"] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
    try {
      fs.writeFileSync(r.filePath, String(text == null ? "" : text), "utf8");
      return { ok: true, path: r.filePath };
    } catch (e) {
      return { ok: false, error: "write-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // 桌面版设置
  ipcMain.handle("native:getSettings", () => getSettings());
  ipcMain.handle("native:setSettings", (_e, patch) => {
    try {
      return setSettings(patch);
    } catch (e) {
      return { ok: false, error: "save-error" };
    }
  });

  // DNS：只读列出记录
  ipcMain.handle("native:dnsList", async (_e, cfg) => {
    try {
      return await dns.listRecords((cfg && cfg.provider) || "cloudflare", cfg || {});
    } catch (e) {
      return { ok: false, error: "dns-list-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // DNS：预览变更（先读现有记录，再算计划，不写任何记录）
  ipcMain.handle("native:dnsPreview", async (_e, cfg, targets) => {
    try {
      const c = cfg || {};
      const listed = await dns.listRecords(c.provider || "cloudflare", c);
      if (!listed.ok) return listed;
      const plan = dns.buildPlan(listed.records, targets || []);
      return { ok: true, records: listed.records, plan };
    } catch (e) {
      return { ok: false, error: "dns-preview-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // DNS：按预览计划推送（只在用户点了“立即推送”后调用）
  ipcMain.handle("native:dnsPush", async (_e, cfg, plan) => {
    try {
      return await dns.applyPlan((cfg && cfg.provider) || "cloudflare", cfg || {}, plan || []);
    } catch (e) {
      return { ok: false, error: "dns-push-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // Telegram 通知
  ipcMain.handle("native:notifyTelegram", async (_e, cfg, text) => {
    try {
      return await notify.sendTelegram(cfg || {}, text);
    } catch (e) {
      return { ok: false, error: "notify-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  /* WebDAV 备份（1.3.17）：只备设置 + 最优 IP 列表；设置里的密钥默认脱敏。 */
  ipcMain.handle("native:webdavBackup", async (_e, opts) => {
    const o = opts || {};
    try {
      return await webdav.backup(o);
    } catch (e) {
      return { ok: false, error: "webdav-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // 检查更新：拉清单、比版本，只查不下载
  ipcMain.handle("native:checkUpdate", async (_e, manifestUrl) => {
    try {
      return await updater.checkForUpdate(manifestUrl || updater.DEFAULT_MANIFEST_URL, "windows", app.getVersion());
    } catch (e) {
      return { ok: false, error: "check-update-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // 下载更新：下载完先验 SHA256，对不上就删掉、绝不安装。
  // portable exe：新 exe 存在当前 exe 旁边，由用户自己关闭旧版、双击新版启动
  // （electron-updater 不会自动更新 portable，这里不假装它能）。
  ipcMain.handle("native:downloadUpdate", async (_e, opts) => {
    const o = opts || {};
    if (typeof o.downloadUrl !== "string" || typeof o.sha256 !== "string") {
      return { ok: false, error: "bad-args" };
    }
    let fileName = typeof o.fileName === "string" ? path.basename(o.fileName.trim()) : "";
    if (!fileName) {
      try {
        fileName = path.basename(new URL(o.downloadUrl).pathname) || "";
      } catch (e) {
        fileName = "";
      }
    }
    if (!fileName || fileName === "." || fileName === "..") return { ok: false, error: "bad-file-name" };
    // 下载目录（2026-12-04 修）：打包时优先 PORTABLE_EXECUTABLE_DIR（portable exe
    // 所在目录），没有它回退系统下载目录；开发时放 userData/updates。
    // 再也不用 path.dirname(process.execPath)——portable 运行时的 execPath 在
    // 临时解压目录里，退出就被清掉（1.3.1→1.3.2 应用内更新就是这么丢的）。
    const destDir = updater.resolveUpdateSaveDir(
      app.isPackaged,
      process.env,
      app.getPath("downloads"),
      path.join(app.getPath("userData"), "updates")
    );
    try {
      return await updater.downloadAndVerify(o.downloadUrl, o.sha256, path.join(destDir, fileName), {
        mirrorPrefix: typeof o.mirrorPrefix === "string" ? o.mirrorPrefix : "",
        /* 1.3.6：下载进度回传渲染器（94MB exe 不该是黑盒等待）。只发数字，
           不碰文件、不改校验逻辑；窗口已关就静默不发。 */
        onProgress: (received, total) => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          mainWindow.webContents.send("native:updateProgress", { received, total: (typeof total === "number" ? total : null) });
        },
      });
    } catch (e) {
      return { ok: false, error: "download-update-error:" + (e && e.message ? e.message : "unknown") };
    }
  });

  // 代理识别：完整检测一次（resolveProxy + 注册表佐证 + net.fetch 出口 IP）。
  // opts.reload=true 时先 forceReloadProxyConfig 再解析（启动/焦点/pre-flight），
  // 60 秒轮询传 reload:false。基线由渲染器随 opts.baseline 带来（存在 DS 里），
  // 主进程不读设置文件。任何一步失败都不抛，失败态统一是 state:"error"。
  ipcMain.handle("native:getProxyStatus", async (_e, opts) => {
    const o = opts || {};
    try {
      return await proxycheck.checkStatus(
        {
          session: mainWindow ? mainWindow.webContents.session : null,
          reload: !!o.reload,
          baseline: o.baseline || null,
        },
        { fetch: (url, fOpts) => net.fetch(url, fOpts) }
      );
    } catch (e) {
      return { state: "error", reason: "check-failed", error: "check-failed", checkedAt: Date.now() };
    }
  });

  // 代理识别：开始优选前的确认弹窗（系统原生对话框，经 IPC 调，渲染器 await）。
  // payload.variant: "proxy"（A 版）/ "unknown"（B 版：出口未识别/未确认）/
  // "error"（C 版：检测失败）。没有永久“不再提醒”——基线学习才是降打扰的办法。
  // 返回 {confirmed, rememberAsDirect}：B 版点“记入直连并继续跑”时
  // rememberAsDirect=true（渲染器把该出口 IP 记入基线再开跑）。
  ipcMain.handle("native:confirmProxyRun", async (_e, payload) => {
    const p = payload || {};
    const variant = p.variant === "proxy" ? "proxy" : (p.variant === "error" ? "error" : "unknown");
    const ipLine = p.egressIp
      ? ("当前出口 IP 是 " + p.egressIp +
        ((typeof p.asn === "number" && p.asn) ? ("（AS" + p.asn + (p.org ? " · " + p.org : "") + "）") : "") +
        ((p.colo || p.loc) ? ("，落地 " + [p.colo, p.loc].filter(Boolean).join("/") ) : "") + "。")
      : "当前出口 IP 没能测到。";
    let title, detail, buttons, defaultId;
    if (variant === "proxy") {
      title = "代理在线";
      detail = "检测到代理在线（" +
        (p.proxyRaw && p.proxyRaw !== "DIRECT" ? ("系统代理 " + p.proxyRaw) : "出口 IP 不在你的直连名单里") +
        "）。现在跑优选，测出来的是代理线路，不是你本地线路。";
      buttons = ["取消", "仍要跑"];
      defaultId = 0;
    } else if (variant === "error") {
      title = "没能确认代理状态";
      detail = "代理检测失败（网络或 Cloudflare 追踪接口不通），现在跑可能测错线路。";
      buttons = ["取消", "仍要跑"];
      defaultId = 0;
    } else {
      title = "出口 IP 还没确认";
      detail = ipLine + "不在你的直连名单里。可能是换了网络，也可能是代理开着。现在跑可能测错线路。";
      buttons = ["记入直连并继续跑", "取消"];
      defaultId = 1;
    }
    const r = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title,
      message: title,
      detail,
      buttons,
      defaultId,
      cancelId: defaultId,
    });
    return { confirmed: variant === "unknown" ? r.response === 0 : r.response === 1, rememberAsDirect: variant === "unknown" && r.response === 0 };
  });

  // 在系统浏览器打开链接
  ipcMain.handle("native:openExternal", async (_e, url) => {
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return { ok: false, error: "bad-url" };
    await shell.openExternal(url);
    return { ok: true };
  });
}

/* ================= 启动 ================= */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(() => {
    buildMenu();
    registerIpc();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
