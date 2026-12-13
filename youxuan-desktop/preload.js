/**
 * preload.js — 渲染器与主进程之间的桥接（context isolation 开启）
 *
 * 只暴露一个受限的 window.youxuanNative 对象：渲染器能调用的全部是
 * 预先定义好的 IPC 方法，不能直接碰 Node、fs 或 Electron 内部对象。
 * Android 版用 Capacitor 插件提供同样形状的 window.youxuanNative，
 * 渲染器代码两边共用。
 */
"use strict";

const { contextBridge, ipcRenderer } = require("electron");
const fs = require("fs");
const path = require("path");
const appConfig = require("./config");

/* 1.3.18：来源注册表快照（五分类 + 隔离池）。数据只在 config/source-registry.json，
   渲染器不读文件，只拿这份纯数据；ci/purity-check.mjs 用同一份文件做验纯。 */
function readSourceRegistry() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, "config", "source-registry.json"), "utf8"));
  } catch (e) {
    return null;
  }
}

contextBridge.exposeInMainWorld("youxuanNative", {
  platform: "electron",

  /* 运行配置（1.3.17）：失败行重训阈值、自动巡检、下载源、WebDAV 默认值。
     渲染器拿不到 Node，只能通过这里读；安卓桥接没有这个字段，用 UMD 模块里的默认值。 */
  appConfig: {
    runtime: appConfig.runtime,
    download: appConfig.download,
    webdav: appConfig.webdav,
    attrib: appConfig.attrib,
  },

  /** 1.3.18 来源注册表快照（官方段 / AS209242 / 已知上游 / 待验 / 隔离） */
  sourceRegistry: readSourceRegistry(),

  /** 一次原生探测：{ok, ms, tcpMs, tlsMs, colo, loc} 或 {ok:false, error}
      opts.port：1.3.6 逐端口探测（不传按 443） */
  probe: (ip, timeoutMs, opts) => ipcRenderer.invoke("native:probe", ip, timeoutMs, opts || {}),

  /** 逐 IP 下载测速：{ok, mbps, bytes, secs} 或 {ok:false, error} */
  download: (ip, opts) => ipcRenderer.invoke("native:download", ip, opts),

  /** WS 握手探测（单个）：{ok, code, ms, status, cfRay}，ok:null = 隧道问题 */
  wsProbe: (ip, opts) => ipcRenderer.invoke("native:wsProbe", ip, opts),

  /** WS 握手探测（批量）：[{ip, ok, code, ms, status, cfRay}] */
  wsProbeBatch: (ips, opts) => ipcRenderer.invoke("native:wsProbeBatch", ips, opts),

  /** 域名解析：{ok, addresses} 或 {ok:false, error} */
  resolve: (host) => ipcRenderer.invoke("native:resolve", host),

  /** 1.3.18：自定义 SNI / Host / path 探测（附加证据） */
  sniProbe: (ip, opts) => ipcRenderer.invoke("native:sniProbe", ip, opts || {}),

  /** 1.3.18：离线归属（ispip 国内跳归属 / BGP 起源 ASN / 自检），三层分开返回 */
  attribStatus: () => ipcRenderer.invoke("native:attribStatus"),
  attribRefresh: () => ipcRenderer.invoke("native:attribRefresh"),
  attribOf: (ip) => ipcRenderer.invoke("native:attribOf", ip),
  attribPrescreen: (ips) => ipcRenderer.invoke("native:attribPrescreen", ips),
  attribSelfCheck: () => ipcRenderer.invoke("native:attribSelfCheck"),

  /** 去程路由追踪（本机 → 目标）：{ok, forward:true, method, protocol, hops, premium, summary, …}
      opts.protocol = "icmp"|"tcp"（1.3.10；tcp 需要 nexttrace） */
  routeTrace: (target, opts) => ipcRenderer.invoke("native:routeTrace", target, opts || {}),

  /** 代理识别：完整检测一次（{reload, baseline}）：{state, proxyOn, egressIp, ...} */
  getProxyStatus: (opts) => ipcRenderer.invoke("native:getProxyStatus", opts || {}),

  /** 代理识别：开始优选前的确认弹窗：{confirmed, rememberAsDirect} */
  confirmProxyRun: (payload) => ipcRenderer.invoke("native:confirmProxyRun", payload || {}),

  /** 检查更新：拉清单、比版本，只查不下载 */
  checkUpdate: (manifestUrl) => ipcRenderer.invoke("native:checkUpdate", manifestUrl),

  /** 下载更新：下载完先验 SHA256，对不上就删掉、绝不安装 */
  downloadUpdate: (opts) => ipcRenderer.invoke("native:downloadUpdate", opts),

  /** 下载进度：主进程 native:updateProgress 事件；返回取消订阅函数（页面卸载/下载结束时调用） */
  onUpdateProgress: (cb) => {
    if (typeof cb !== "function") return () => {};
    const listener = (_e, p) => cb(p || {});
    ipcRenderer.on("native:updateProgress", listener);
    return () => { try { ipcRenderer.removeListener("native:updateProgress", listener); } catch (e) { /* ignore */ } };
  },

  /** 打开文件对话框读一个文本文件：{ok, name, text} / {ok:false, cancelled|error} */
  readTextFile: () => ipcRenderer.invoke("native:readTextFile"),

  /** 保存对话框写一个文本文件：{ok, path} / {ok:false, cancelled|error} */
  saveTextFile: (filename, text) => ipcRenderer.invoke("native:saveTextFile", filename, text),

  /** 桌面版设置（存在本机 userData 的 desktop-settings.json 里） */
  getDesktopSettings: () => ipcRenderer.invoke("native:getSettings"),
  setDesktopSettings: (patch) => ipcRenderer.invoke("native:setSettings", patch),

  /** DNS：只读列出记录 / 预览变更（不写）/ 按预览计划推送 */
  dnsListRecords: (cfg) => ipcRenderer.invoke("native:dnsList", cfg),
  dnsPreview: (cfg, targets) => ipcRenderer.invoke("native:dnsPreview", cfg, targets),
  dnsPush: (cfg, plan) => ipcRenderer.invoke("native:dnsPush", cfg, plan),

  /** Telegram 通知 */
  notifyTelegram: (cfg, text) => ipcRenderer.invoke("native:notifyTelegram", cfg, text),

  /** WebDAV 备份（1.3.17）：只传设置 + 最优 IP 列表，不传全量历史 */
  webdavBackup: (opts) => ipcRenderer.invoke("native:webdavBackup", opts || {}),

  /** 下载段的 429 轮换日志（主进程 native:downloadLog 事件） */
  onDownloadLog: (cb) => {
    if (typeof cb !== "function") return () => {};
    const listener = (_e, msg) => cb(msg);
    ipcRenderer.on("native:downloadLog", listener);
    return () => { try { ipcRenderer.removeListener("native:downloadLog", listener); } catch (e) { /* ignore */ } };
  },

  /** 在系统浏览器打开链接 */
  openExternal: (url) => ipcRenderer.invoke("native:openExternal", url),
});
