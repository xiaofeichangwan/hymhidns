/**
 * desktop.js — 桌面版 / Android 版的桥接与原生功能（原创代码）
 *
 * 在渲染器 index.html 的主脚本之后加载。只在存在 window.youxuanNative
 *（Electron preload 或 Android Capacitor 桥接）时启用；用纯浏览器打开
 * 本文件时，桌面版入口会被隐藏，页面保持原有的浏览器行为。
 *
 * 职责：
 *  - 把原生探测（probe）包装成渲染器 probeOnce 能用的样子，并记录 TCP/TLS/colo
 *  - 保留过滤：丢包上限 / 下载阈值 / 地区屏蔽
 *  - 下载段（第四段）：对保留名单前 N 个做原生逐 IP 下载测速
 *  - 跑完钩子：Telegram 通知、定时自动推送
 *  - 桌面版设置页：任务暂停、定时任务、DNS 推送、Telegram、配置导入导出、Top-N 复制
 *  - 定时器：到点自动跑一次优选
 */
(function () {
  "use strict";

  var NATIVE = window.youxuanNative || null;

  /* 没有原生桥接：隐藏桌面版入口，什么也不做 */
  if (!NATIVE) {
    document.querySelectorAll('[data-nav="desktop"]').forEach(function (b) { b.remove(); });
    return;
  }

  var PLATFORM = NATIVE.platform || "electron";
  /* 桌面专属桥接能力探测：没有就不渲染入口（安卓桥接没有代理识别 / WS 探测）。
     1.3.6：路由面板在生成安卓副本时整段删掉；这里管左下角代理徽章与桌面版页里的分区。 */
  var HAS_PROXY = !!(NATIVE.getProxyStatus && NATIVE.confirmProxyRun);
  var HAS_WS = !!NATIVE.wsProbeBatch;
  if (!HAS_PROXY) {
    ["yxProxyBadge", "yxProxySub"].forEach(function (id) {
      var e = document.getElementById(id);
      if (e) e.style.display = "none";
    });
  }

  /* ================= 桌面版设置（存在主进程 userData / Android SharedPreferences） ================= */
  /* 1.3.17：运行配置由 preload 从 config/app.json 挂到 appConfig（安卓桥接没有时用空对象，走下面的安全默认值） */
  var APP_CFG = (typeof NATIVE !== "undefined" && NATIVE && NATIVE.appConfig) || {};
  var WD_CFG = APP_CFG.webdav || {};
  var DS_DEFAULTS = {
    lossCap: 15,            /* 丢包率上限 %，0 = 不过滤 */
    minDl: 0,               /* 最低下载 Mbps，0 = 不过滤 */
    wJit: 0.5,              /* v28：综合评分抖动权重（默认 0.5） */
    wLoss: 8,               /* v28：综合评分丢包权重 ms/%（默认 8） */
    wDlCap: 80,             /* v28：综合评分下载加分封顶 ms（默认 80，40Mbps 即封顶） */
    portFilter: 443,        /* 1.3.6：候选没自带端口时用的探测端口；0 = 不限（按 443） */
    blockRegions: "",       /* 屏蔽的地区码，逗号分隔，如 US,FR */
    allowRegions: "",       /* v25 补齐：允许的地区码（白名单），逗号分隔，空 = 不限；未知地区不受白名单限制 */
    dlStageEnabled: true,   /* 下载段（第四段）开关 */
    dlStageTopN: 10,
    dlStageBytes: 5242880,
    dlStageShards: 4,
    stabilityRounds: 1,     /* 1.3.15：下载测速通过后的稳定性复测轮数（0 = 关，1–5，默认 1） */
    wsSni: "aws.zupi.eu.cc", /* WS 握手探测 SNI（隧道域名，阶段一第 1 项） */
    wsPath: "/vless-argo",   /* WS 握手探测路径（活着的 Argo VLESS 路径；旧 /vless-ws 已死） */
    scheduleEnabled: false,
    scheduleHours: 6,
    scheduleAutoPush: false,
    canaryEnabled: false,   /* 1.3.6：轻量金丝雀巡检——定时到点只复测边缘池并补货，不跑全量 */
    canaryTopN: 30,         /* 每轮最多复测多少个边缘 IP */
    canaryFails: 2,         /* 复测 n 次里失败达到这个数就淘汰（默认 2/3） */
    lastRunAt: 0,
    dnsProvider: "cloudflare",
    cfToken: "", cfZoneId: "", dnsRecordName: "yx",
    dnsSplit: false,        /* 按运营商分流：ct / cm / cu 各一条记录 */
    dnsCtName: "ct.yx", dnsCmName: "cm.yx", dnsCuName: "cu.yx",
    dnsProxied: false,
    dnsPushConfirmed: false, /* 是否手动预览并推送过一次（自动推送的前提） */
    dnspodToken: "", dnspodDomain: "",
    aliyunKey: "", aliyunSecret: "", aliyunDomain: "",
    telegramEnabled: false,
    telegramBotToken: "", telegramChatId: "", telegramApiBaseUrl: "",
    updateManifestUrl: "https://hym.hidns.vip/youxuan-desktop/updates.json",
    updateMirror: "",       /* 下载镜像/加速前缀（可空）：留空走 GitHub Releases；含 {url} 占位符则替换，否则当前缀拼接 */
    autoUpdateCheck: true,   /* 每天最多自动查一次，只查不下载 */
    lastUpdateCheckAt: 0,
    routeConcurrency: 4,    /* 1.3.7：去程路由同时跑几条（1–5，默认 4） */
    routeProtocol: "icmp",  /* 1.3.10：路由探测协议 icmp（默认）/ tcp（需 nexttrace，绕过手机流量 ICMP 过滤） */
    huntLine: "联通家宽",    /* 1.3.7：实验记录表的线路列（联通家宽 / 电信公司 / 手机流量电信 / 中转机） */
    huntPeriod: "晚高峰",    /* 1.3.7：实验记录表的时段列（晚高峰 / 深夜 / 工作时间 / 自定义） */
    huntSamples: [],       /* 1.3.8：狩猎记录表的测量明细（每次追踪一条，不合并；上限 tracehunt.HUNT_SAMPLE_MAX） */
    huntSessionAt: 0,      /* 1.3.8：当前狩猎会话开始时间（「新一轮」只换这个标记，历史样本保留） */
    proxyBaseline: { ips: [], knownProxyIps: [] }, /* 1.3.4 代理识别：直连出口 IP 基线（精确 IP，不做 ASN//24 自动匹配）与用户标记过的代理出口 IP；不走桌面版页输入框，只走专用确认入口 */
    webdavEnabled: false,   /* 1.3.17：WebDAV 备份总开关（只备设置 + 最优 IP 列表） */
    webdavUrl: (typeof WD_CFG.url === "string" ? WD_CFG.url : ""),
    webdavUser: (typeof WD_CFG.username === "string" ? WD_CFG.username : ""),
    webdavPass: (typeof WD_CFG.password === "string" ? WD_CFG.password : ""),
    webdavRemotePath: (typeof WD_CFG.remotePath === "string" && WD_CFG.remotePath ? WD_CFG.remotePath : "youxuan/backup.json"),
    webdavAuto: !!WD_CFG.auto,
    webdavIntervalHours: (typeof WD_CFG.intervalHours === "number" && WD_CFG.intervalHours > 0 ? WD_CFG.intervalHours : 24),
    webdavIncludeSecrets: !!WD_CFG.includeSecrets,
    webdavLastAt: 0
  };
  var DS = {};
  Object.keys(DS_DEFAULTS).forEach(function (k) { DS[k] = DS_DEFAULTS[k]; });

  var dsSaveTimer = null;
  function saveDS() {
    if (dsSaveTimer) clearTimeout(dsSaveTimer);
    dsSaveTimer = setTimeout(function () {
      dsSaveTimer = null;
      try { NATIVE.setDesktopSettings(DS); } catch (e) { /* ignore */ }
    }, 200);
  }

  /* ================= 原生探测包装 ================= */
  window.__yxNativeMeta = {}; /* ip -> {tcp, tls, colo, loc}（本轮探测的附加数据） */

  window.__yxNativeProbeOnce = function (ip, timeoutMs, signal, port) {
    if (signal && signal.aborted) return Promise.resolve(null);
    var p = Math.round(+port);
    var opts = (isFinite(p) && p >= 1 && p <= 65535) ? { port: p } : undefined;
    return NATIVE.probe(ip, timeoutMs, opts).then(function (res) {
      if (signal && signal.aborted) return null;
      if (!res || !res.ok) return null;
      window.__yxNativeMeta[ip] = { tcp: res.tcpMs, tls: res.tlsMs, colo: res.colo, loc: res.loc };
      return (typeof res.ms === "number" && isFinite(res.ms)) ? res.ms : null;
    }).catch(function () { return null; });
  };

  /* ================= 保留过滤 ================= */
  window.__yxKeepFilter = function (r) {
    /* v30：边缘池重测通过（edgePromoted）的 IP 不受丢包上限限制（与渲染器 passesLossCap 同口径，
       否则 1/5=20% 的丢包率永远过不了默认 15% 上限，边缘池就没有出口） */
    if (!r.edgePromoted && DS.lossCap > 0) {
      var lp = lossPct(r);
      if (lp != null && lp > DS.lossCap) return false;
    }
    if (DS.minDl > 0) {
      /* B2：只认逐 IP 速度（原生实测 r.dl，其次反代榜单 pxSpeedOf），永不用 dlValueOf——
         它的 lineInfo.down 兜底是整条线路的速度，会让没测过下载的 IP 绕过最低下载门槛 */
      var v = (typeof r.dl === "number" && isFinite(r.dl)) ? r.dl : pxSpeedOf(r.ip);
      if (v == null || v < DS.minDl) return false;
    }
    /* v25 补齐白名单：白名单非空时，只保留名单里的地区；未知地区不受白名单限制（与网页版 regionAllowed 一致），黑名单优先 */
    if (DS.allowRegions) {
      var allowed = DS.allowRegions.split(/[,，\s]+/).map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean);
      if (allowed.length) {
        var ccA = (r.region || (r.geo && r.geo.cc) || "").toUpperCase();
        if (ccA && ccA !== "UNKNOWN" && allowed.indexOf(ccA) < 0) return false;
      }
    }
    if (DS.blockRegions) {
      var blocked = DS.blockRegions.split(/[,，\s]+/).map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean);
      if (blocked.length) {
        var cc = (r.region || (r.geo && r.geo.cc) || "").toUpperCase();
        if (cc && blocked.indexOf(cc) >= 0) return false;
      }
    }
    return true;
  };

  /* v25 同步桥接：渲染器 computeGroups / lossCapVal / minDlKeepVal 读桌面版设置用
     （丢包上限、最低下载、白名单、黑名单），没有它时渲染器回退到网页版 DOM 输入/默认值 */
  window.__yxDesktopKeep = function () {
    return { lossCap: DS.lossCap, minDl: DS.minDl, allow: DS.allowRegions, block: DS.blockRegions,
      wJit: DS.wJit, wLoss: DS.wLoss, wDlCap: DS.wDlCap, portFilter: DS.portFilter };
  };

  /* v28：渲染器设置页（SET_FIELDS）改权重 / 端口过滤时写回 DS；没有桥接时渲染器用自己的 webWeights */
  window.__yxDesktopSetWeights = function (patch) {
    if (!patch || typeof patch !== "object") return;
    if (typeof patch.jit === "number" && isFinite(patch.jit)) DS.wJit = Math.min(5, Math.max(0, patch.jit));
    if (typeof patch.loss === "number" && isFinite(patch.loss)) DS.wLoss = Math.min(50, Math.max(0, patch.loss));
    if (typeof patch.dlCap === "number" && isFinite(patch.dlCap)) DS.wDlCap = Math.min(200, Math.max(0, patch.dlCap));
    saveDS();
    syncDesktopInputs();
  };
  window.__yxDesktopSetPortFilter = function (v) {
    var n = Math.round(+v);
    if (isNaN(n)) return;
    DS.portFilter = Math.min(65535, Math.max(0, n));
    saveDS();
    syncDesktopInputs();
  };
  /* v1.3.1：总览面板改丢包上限 / 保留最低下载时写回 DS（与 __yxDesktopSetWeights / __yxDesktopSetPortFilter 同款） */
  window.__yxDesktopSetLossCap = function (v) {
    var n = Math.round(+v);
    if (isNaN(n)) return;
    DS.lossCap = Math.min(100, Math.max(0, n));
    saveDS();
    syncDesktopInputs();
  };
  window.__yxDesktopSetMinDl = function (v) {
    var n = +v;
    if (isNaN(n)) return;
    DS.minDl = Math.max(0, n);
    saveDS();
    syncDesktopInputs();
  };
  window.__yxDesktopResetWeights = function () {
    DS.wJit = 0.5; DS.wLoss = 8; DS.wDlCap = 80; DS.portFilter = 443;
    saveDS();
    syncDesktopInputs();
  };
  /* N8（1.3.5/v31）：恢复桌面默认——整份 DS 回到 DS_DEFAULTS（Cloudflare Token、DNS 推送、
     Telegram、定时任务、WS 探测、代理基线都会清空），只由渲染器在显式确认后调用；不要默认调用。 */
  window.__yxDesktopResetAll = function () {
    Object.keys(DS_DEFAULTS).forEach(function (k) {
      DS[k] = (k === "proxyBaseline") ? { ips: [], knownProxyIps: [] } : DS_DEFAULTS[k];
    });
    saveDS();
    syncDesktopInputs();
  };

  /* ================= 下载段（第四段） ================= */
  /* v25（星辰审）：下载段接 abort 信号——停止后不再取新 IP 测下载（已在测的跑完为止，不中途取消 IPC），
       跑完由 runTest 判断 abort 后跳过 runs 写入 */
  /* 1.3.17（P1-4）：下载源从 config/app.json 来（preload 已挂到 appConfig），429 时主进程轮换 */
  function downloadCfg() {
    var c = (NATIVE && NATIVE.appConfig && NATIVE.appConfig.download) || {};
    return {
      downloadUrls: Array.isArray(c.urls) ? c.urls : undefined,
      rotateOn429: c.rotateOn429 !== false,
      /* 1.3.18（cfnb 的 BANDWIDTH_NODE_INTERVAL，部分同步）：相邻两 IP 间隔，0 = 不节流 */
      nodeIntervalMs: (typeof c.nodeIntervalMs === "number" && isFinite(c.nodeIntervalMs) && c.nodeIntervalMs > 0) ? Math.round(c.nodeIntervalMs) : 0
    };
  }

  window.__yxDownloadStage = function (byIp, signal) {
    if (!DS.dlStageEnabled) return Promise.resolve();
    var groups = computeGroups(results, selectedRegions, +$("keepPer").value, +$("latCap").value, "quality");
    var kept = [];
    groups.forEach(function (g) { kept = kept.concat(g.kept); });
    kept = sortAlive(kept, "quality").slice(0, Math.max(0, DS.dlStageTopN || 0));
    /* B9(a)：再过一次保留过滤——computeGroups 之后 DS 改了也以当前设置为准，不测会被过滤的 IP */
    var beforeKeep = kept.length;
    kept = kept.filter(window.__yxKeepFilter);
    if (kept.length < beforeKeep) log("下载段：保留过滤又筛掉 " + (beforeKeep - kept.length) + " 个，不测下载", "info");
    if (!kept.length) return Promise.resolve();
    log("下载段开始：对保留前 " + kept.length + " 个做逐 IP 下载测速（原生实测）…");
    var conc = 3, idx = 0, done = 0;
    var nodeGap = downloadCfg().nodeIntervalMs;
    if (nodeGap > 0) log("下载段：相邻 IP 间隔 " + nodeGap + "ms（config download.nodeIntervalMs，cfnb 的 BANDWIDTH_NODE_INTERVAL 部分同步）", "info");
    function lane() {
      if ((signal && signal.aborted) || idx >= kept.length) return Promise.resolve();
      var r = kept[idx++];
      var dc = downloadCfg();
      var gapWait = (nodeGap > 0) ? new Promise(function (res) { setTimeout(res, nodeGap); }) : Promise.resolve();
      return gapWait.then(function () {
        return NATIVE.download(r.ip, {
          bytes: DS.dlStageBytes || 5242880,
          shards: DS.dlStageShards || 4,
          timeoutMs: 15000,
          downloadUrls: dc.downloadUrls,
          rotateOn429: dc.rotateOn429,
          port: (typeof r.port === "number" && r.port > 0) ? r.port : undefined
        });
      }).then(function (res) {
        if (res && res.ok) {
          r.dl = res.mbps;
          var u = byIp.get(r.ip);
          if (u) u.dl = res.mbps;
        }
        if (res && res.rotations && res.rotations.length) {
          /* 主进程没订阅到事件时的兜底：至少把轮换结果记进本轮日志 */
          res.rotations.forEach(function (m) { log(m, "warn"); });
        }
      }).catch(function () { /* 单个失败不中断整段 */ }).then(function () {
        done++; /* B9(b)：失败也计入 done，停止日志不再少计 */
        if (done % 5 === 0 || done === kept.length) renderRanking();
        return lane();
      });
    }
    var lanes = [];
    for (var i = 0; i < Math.min(conc, kept.length); i++) lanes.push(lane());
    return Promise.all(lanes).then(function () {
      if (signal && signal.aborted) {
        log("下载段已停止：只测了 " + done + "/" + kept.length + " 个", "warn");
        return;
      }
      var okN = kept.filter(function (r) { return typeof r.dl === "number"; }).length;
      log("下载段完成：保留前 " + kept.length + " 个里 " + okN + " 个测到真实下载速度", okN > 0 ? "ok" : "warn");
    });
  };

  /* ================= 稳定性复测段（1.3.15，借鉴 MIKASA v1.1.1 的想法，代码原创） =================
     只对下载测速通过的候选（r.ok 且 r.dl>0）再做 rounds 轮短期延迟复测（默认 1，0 = 关，最多 5），
     稳定百分比 = 成功轮数 / 轮数。结果只写回 r.stab 供结果行展示，不改保留名单 / 排序 / 导出判定。
     停止语义与下载段一致：停止后不再开新 IP，已跑完的保留，由 runTest 判定不写历史。 */
  window.__yxStabilityRounds = function () {
    var n = Math.round(+DS.stabilityRounds);
    return isFinite(n) ? Math.min(5, Math.max(0, n)) : 1;
  };
  window.__yxStabilityStage = function (byIp, signal) {
    var rounds = window.__yxStabilityRounds();
    if (!rounds) { log("稳定性复测：已关闭（轮数 0）", "info"); return Promise.resolve(); }
    var list = (typeof stabilityCandidatesOf === "function") ? stabilityCandidatesOf(byIp) : [];
    if (!list.length) {
      log("稳定性复测：本轮没有下载测速通过的候选，跳过（网页版没有下载段，这段本身不跑）", "info");
      return Promise.resolve();
    }
    log("稳定性复测开始：对 " + list.length + " 个下载测速通过的候选各复测 " + rounds + " 轮（短期延迟，超时 2000ms）…");
    var conc = 3, idx = 0, done = 0;
    function lane() {
      if ((signal && signal.aborted) || idx >= list.length) return Promise.resolve();
      var r = list[idx++];
      var okN = 0, chain = Promise.resolve();
      for (var i = 0; i < rounds; i++) {
        (function () {
          chain = chain.then(function () {
            if (signal && signal.aborted) return null;
            var port = (typeof r.port === "number" && r.port > 0) ? r.port : undefined;
            return probeOnce(r.ip, 2000, signal, port).then(function (ms) { if (ms != null) okN++; });
          });
        })();
      }
      return chain.then(function () {
        /* 1.3.15 评审修复（P1）：停止发生在复测进行中时，链尾不能再写“完整”百分比。
           已停止的候选只标未完成态（pct 留空、不计入完成数），不写半成品百分比进定版；
           写回前查 aborted（与 lane 开头、每轮步骤的检查成对），abort 后 resolve 的半成品一律丢弃。 */
        if (signal && signal.aborted) {
          var abortedStab = { rounds: rounds, ok: okN, pct: null, state: "aborted" };
          r.stab = abortedStab;
          var au = byIp.get(r.ip);
          if (au) au.stab = abortedStab;
          return lane();
        }
        var stab = { rounds: rounds, ok: okN, pct: stabilityPctOf(okN, rounds) };
        r.stab = stab;
        var u = byIp.get(r.ip);
        if (u) u.stab = stab;
        done++;
        if (done % 5 === 0 || done === list.length) renderRanking();
        return lane();
      });
    }
    var lanes = [];
    for (var i2 = 0; i2 < Math.min(conc, list.length); i2++) lanes.push(lane());
    return Promise.all(lanes).then(function () {
      if (signal && signal.aborted) {
        log("稳定性复测已停止：只测了 " + done + "/" + list.length + " 个", "warn");
        return;
      }
      var full = list.filter(function (r) { return r.stab && r.stab.pct === 100; }).length;
      log("稳定性复测完成：" + list.length + " 个候选里稳定 100% 的 " + full + " 个（只作参考，不改保留与排序）", full > 0 ? "ok" : "warn");
    });
  };

  /* ================= WS 握手探测段（第五段，阶段一第 1 项） ================= */
  /* 只对保留名单前 30 个做：SNI=隧道域名、空 VLESS 头（不发真实 UUID），
     看 101 或源站 400 判定可用；N1（1.3.5/v31）：429（CF 限流）与 502/503/504/521
     （隧道/源站过载）是 ok:null，不记 IP 不可用，也不参与“可用”判定。
     结果写到每个结果对象的 r.wsOk / r.wsCode / r.wsMs / r.wsSni 上，
     同时记进 window.__yxNativeMeta[ip].ws。
     注意：第二阶段才在 runTest 里调用它；这里只提供函数，不接线。 */
  window.__yxWsProbeStage = function (keptList, signal) {
    var kept = (keptList || []).slice(0, 30);
    if (!kept.length) return Promise.resolve([]);
    /* Android 桥接没有 wsProbeBatch：整段跳过，不报错、不出标签（桌面版专属） */
    if (!NATIVE.wsProbeBatch) return Promise.resolve([]);
    var sni = DS.wsSni || "aws.zupi.eu.cc";
    var path = DS.wsPath || "/vless-argo";
    log("WS 握手探测开始：对保留前 " + kept.length + " 个做 WS 握手探测（SNI=" + sni + "，路径=" + path + "，并发≤5、启动间隔≥3s）…");
    var ips = kept.map(function (r) { return r.ip; });
    var opts = { sni: sni, path: path, timeoutMs: 5000 };
    var call;
    if (NATIVE.wsProbeBatch) {
      call = NATIVE.wsProbeBatch(ips, opts);
    } else {
      /* 旧桥接没有批量接口：逐个调单个接口，启动间隔 3s（防 CF 对 WS 升级限速） */
      var seqResults = [];
      var chain = Promise.resolve();
      ips.forEach(function (ip, i) {
        chain = chain.then(function () {
          if (i > 0) return new Promise(function (res) { setTimeout(res, 3000); });
        }).then(function () {
          return NATIVE.wsProbe(ip, opts).then(function (r) {
            seqResults.push(r);
          }).catch(function () {
            seqResults.push({ ok: false, code: "probe-error", ms: 0, status: null, cfRay: null });
          });
        });
      });
      call = chain.then(function () { return seqResults; });
    }
    return Promise.resolve(call).then(function (results) {
      var okN = 0, tunN = 0, badN = 0;
      (results || []).forEach(function (res, i) {
        var r = kept[i];
        if (!r || !res) return;
        r.wsOk = (res.ok === true) ? true : ((res.ok === null) ? null : false);
        r.wsCode = res.code || null;
        r.wsMs = (typeof res.ms === "number" && isFinite(res.ms)) ? res.ms : null;
        r.wsSni = sni;
        if (!window.__yxNativeMeta[r.ip]) window.__yxNativeMeta[r.ip] = {};
        window.__yxNativeMeta[r.ip].ws = { ok: r.wsOk, code: r.wsCode, ms: r.wsMs, sni: sni };
        if (res.ok === true) okN++;
        else if (res.ok === null) tunN++;
        else badN++;
      });
      if (signal && signal.aborted) {
        log("WS 握手探测已停止：只测了 " + (okN + tunN + badN) + "/" + kept.length + " 个", "warn");
        return results || [];
      }
      /* N1：完成日志补 code 分解（之前只有可用/隧道问题/不可用三个总数，看不到 429） */
      var codeCounts = {};
      (results || []).forEach(function (res) {
        if (res && res.ok !== true && res.code) codeCounts[res.code] = (codeCounts[res.code] || 0) + 1;
      });
      var codeParts = Object.keys(codeCounts).sort().map(function (c) { return c + " " + codeCounts[c] + " 个"; });
      log("WS 握手探测完成：SNI=" + sni + " 路径=" + path + "，可用 " + okN + " 个 / 隧道问题 " + tunN + " 个 / 不可用 " + badN + " 个" + (codeParts.length ? "（" + codeParts.join("、") + "）" : ""), okN > 0 ? "ok" : "warn");
      return results || [];
    }).catch(function () {
      log("WS 握手探测失败", "err");
      return [];
    });
  };

  /* ================= 跑完钩子 ================= */
  /* ================= WebDAV 备份（1.3.17） =================
     只传「设置 + 最优 IP 列表」，不传 runs / 全量历史；手动与自动两个入口共用同一个 IPC。 */
  function webdavDue() {
    var iv = Math.max(1, +DS.webdavIntervalHours || 24);
    var last = +DS.webdavLastAt || 0;
    return !last || Date.now() - last >= iv * 3600 * 1000;
  }
  function runWebdavBackup(manual) {
    var st = el("yxWebdavStatus");
    if (!DS.webdavEnabled) { if (manual) log("WebDAV 备份未启用：先在桌面版页打开开关", "warn"); return Promise.resolve(false); }
    if (!DS.webdavUrl) { if (manual) log("WebDAV 备份：还没填地址", "warn"); return Promise.resolve(false); }
    if (!NATIVE || typeof NATIVE.webdavBackup !== "function") { if (manual) log("当前端不支持 WebDAV 备份", "warn"); return Promise.resolve(false); }
    if (st) st.textContent = "正在备份…";
    var best = keptResults().slice(0, 100).map(function (r) {
      return { ip: r.ip, port: r.port, region: r.region, carrier: r.carrier, avg: r.avg, fail: r.fail, dl: r.dl, score: (typeof scoreOf === "function" ? scoreOf(r) : null) };
    });
    var verEl = el("verBadge");
    var ver = verEl ? (String(verEl.textContent || "").match(/v(\d+\.\d+\.\d+)/) || [])[1] : "";
    return NATIVE.webdavBackup({
      settings: DS,
      bestIps: best,
      version: ver || "",
      webdav: {
        enabled: true, url: DS.webdavUrl, username: DS.webdavUser, password: DS.webdavPass,
        remotePath: DS.webdavRemotePath, auto: DS.webdavAuto, intervalHours: DS.webdavIntervalHours,
        includeSecrets: !!DS.webdavIncludeSecrets
      }
    }).then(function (res) {
      if (res && res.ok) {
        DS.webdavLastAt = Date.now();
        saveDS();
        if (st) st.textContent = "上次成功备份：" + fmtTime(new Date(DS.webdavLastAt));
        log("WebDAV 备份完成：" + res.counts.bestIps + " 个最优 IP + " + res.counts.settings + " 项设置（" + (res.bytes / 1024).toFixed(1) + " KB）" + (res.redactedKeys && res.redactedKeys.length ? ("；已脱敏 " + res.redactedKeys.length + " 个密钥字段") : ""), "ok");
        return true;
      }
      if (st) st.textContent = "备份失败：" + (res && res.error ? res.error : "未知");
      log("WebDAV 备份失败：" + (res && res.error ? res.error : "未知"), "err");
      return false;
    }).catch(function (e) {
      if (st) st.textContent = "备份失败：" + (e && e.message ? e.message : "未知");
      log("WebDAV 备份失败：" + (e && e.message ? e.message : "未知"), "err");
      return false;
    });
  }
  window.__yxWebdavBackup = runWebdavBackup;

  window.__yxDesktopAfterRun = function (summary) {
    DS.lastRunAt = Date.now();
    saveDS();
    /* Telegram 通知 */
    if (DS.telegramEnabled && DS.telegramBotToken && DS.telegramChatId) {
      var top = keptResults().slice(0, 5);
      var text = "在线优选完成\n候选 " + summary.total + " 个 · 存活 " + summary.alive + " 个 · 保留 " + summary.kept + " 个";
      if (top.length) {
        text += "\n最快：";
        top.forEach(function (r, i) {
          text += "\n" + (i + 1) + ". " + r.ip + " " + (r.avg != null ? r.avg + "ms" : "—") + (r.region ? " " + r.region : "");
        });
      }
      NATIVE.notifyTelegram({
        telegramBotToken: DS.telegramBotToken,
        telegramChatId: DS.telegramChatId,
        telegramApiBaseUrl: DS.telegramApiBaseUrl
      }, text).then(function (res) {
        if (res && res.ok) log("Telegram 通知已发送", "ok");
        else log("Telegram 通知发送失败：" + (res && res.error ? res.error : "未知"), "err");
      }).catch(function () { /* ignore */ });
    }
    /* 定时自动推送：只在手动预览并推送过一次之后才自动推，且分流模式不自动推 */
    if (DS.scheduleAutoPush && DS.dnsPushConfirmed && !DS.dnsSplit) {
      autoPushTop1();
    }
    /* 1.3.17：WebDAV 自动备份（只备设置 + 最优 IP 列表，按间隔） */
    if (DS.webdavEnabled && DS.webdavAuto && DS.webdavUrl && webdavDue()) {
      runWebdavBackup(false);
    }
  };

  /* 1.3.16：DNS 推送结果计数——只算真正写了的条目（noop 不算），失败条数给「🟡 半成功」用 */
  function dnsApplyCounts(res) {
    var okN = 0, badN = 0;
    ((res && res.applied) || []).forEach(function (a) { if (a && a.result !== "noop") okN++; });
    badN = ((res && res.failed) || []).length;
    return { ok: okN, bad: badN };
  }

  function dnsCfg() {
    return {
      provider: DS.dnsProvider,
      token: DS.cfToken, zoneId: DS.cfZoneId, recordName: DS.dnsRecordName,
      dnspodToken: DS.dnspodToken, dnspodDomain: DS.dnspodDomain,
      aliyunKey: DS.aliyunKey, aliyunSecret: DS.aliyunSecret, aliyunDomain: DS.aliyunDomain
    };
  }

  function autoPushTop1() {
    var top = keptResults().slice(0, 1);
    if (!top.length) { log("定时自动推送跳过：本轮没有保留 IP", "warn"); return; }
    /* B3：按最快 IP 的地址族选记录类型（IPv6 → AAAA，其余 → A）；dnsTargetsFor 在渲染器主脚本里 */
    var targets = (typeof dnsTargetsFor === "function")
      ? dnsTargetsFor([top[0].ip], DS.dnsRecordName, !!DS.dnsProxied)
      : [{ name: DS.dnsRecordName, type: "A", content: top[0].ip, ttl: 60, proxied: !!DS.dnsProxied }];
    NATIVE.dnsPreview(dnsCfg(), targets).then(function (pv) {
      if (!pv || !pv.ok) { log("定时自动推送预览失败：" + (pv && pv.error ? pv.error : "未知"), "err"); return; }
      var writes = (pv.plan || []).filter(function (p) { return p.action !== "noop"; });
      if (!writes.length) { log("定时自动推送：DNS 记录已是最新，不用改", "ok"); return; }
      return NATIVE.dnsPush(dnsCfg(), pv.plan).then(function (res) {
        if (res && res.ok) log("定时自动推送完成：" + DS.dnsRecordName + " → " + top[0].ip, "ok");
        else if (res && res.half) {
          var c = dnsApplyCounts(res);
          log("定时自动推送半成功（🟡）：成功 " + c.ok + " 条，失败 " + c.bad + " 条（" + (res.error || "未知") + "）；没成功的请检查 Token / 域名后在 DNS 面板补", "warn");
        } else log("定时自动推送失败：" + (res && res.error ? res.error : "未知"), "err");
      });
    }).catch(function () { /* ignore */ });
  }

  /* ================= 代理识别（1.3.4，设计见 hidden_files/2026-12-04-proxy-indicator-design.md） ================= */
  /* 检测本身在主进程 proxycheck.js（resolveProxy + 注册表佐证 + net.fetch 出口 IP
     比对直连基线）；这里只做：基线存取（DS.proxyBaseline）、指示器渲染、
     开始优选门禁、轮询/焦点刷新、定时器跳过。判定偏向“代理在线”一侧。 */
  var PROXY_CARRIER_ASNS = { "联通": [4837, 10099, 17621, 17816, 9929], "电信": [4134, 4809, 23764, 4812], "移动": [9808, 58453, 56040, 58807] };
  var PROXY_BASELINE_MAX = 20;

  function suggestProxyLabel(asn) {
    var n = +asn;
    if (!asn || isNaN(n)) return "";
    var keys = Object.keys(PROXY_CARRIER_ASNS);
    for (var i = 0; i < keys.length; i++) {
      if (PROXY_CARRIER_ASNS[keys[i]].indexOf(n) >= 0) return keys[i];
    }
    return "";
  }

  function normalizeProxyBaseline() {
    if (!DS.proxyBaseline || typeof DS.proxyBaseline !== "object") DS.proxyBaseline = { ips: [], knownProxyIps: [] };
    if (!Array.isArray(DS.proxyBaseline.ips)) DS.proxyBaseline.ips = [];
    if (!Array.isArray(DS.proxyBaseline.knownProxyIps)) DS.proxyBaseline.knownProxyIps = [];
  }

  /* 渲染器侧的基线维护（与主进程 proxycheck.js 的 addBaselineIp /
     addKnownProxyIp 同规则：精确 IP、上限 20 条、淘汰最旧的；proxycheck.js
     是 Node 模块，渲染器 require 不到，所以这里 mirroring 一份小逻辑） */
  function proxyBaselineAdd(ip, label, asn, org) {
    normalizeProxyBaseline();
    var now = Date.now();
    var list = DS.proxyBaseline.ips;
    var cur = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].ip === ip) { cur = list[i]; break; }
    }
    var useLabel = (label || "").trim() || suggestProxyLabel(asn) || "";
    if (cur) {
      cur.lastSeenAt = now;
      if (useLabel) cur.label = useLabel;
      if (typeof asn === "number") cur.asn = asn;
      if (org) cur.org = org;
    } else {
      list.push({ ip: ip, family: ip.indexOf(":") >= 0 ? 6 : 4, label: useLabel, asn: (typeof asn === "number" ? asn : null), org: org || null, addedAt: now, lastSeenAt: now });
    }
    while (list.length > PROXY_BASELINE_MAX) {
      var oldest = 0;
      for (var j = 1; j < list.length; j++) {
        if ((list[j].lastSeenAt || 0) < (list[oldest].lastSeenAt || 0)) oldest = j;
      }
      list.splice(oldest, 1);
    }
    saveDS();
    return useLabel;
  }

  function proxyKnownAdd(ip, asn, org) {
    normalizeProxyBaseline();
    var now = Date.now();
    var list = DS.proxyBaseline.knownProxyIps;
    var cur = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].ip === ip) { cur = list[i]; break; }
    }
    if (cur) {
      cur.markedAt = now;
      if (typeof asn === "number") cur.asn = asn;
      if (org) cur.org = org;
    } else {
      list.push({ ip: ip, family: ip.indexOf(":") >= 0 ? 6 : 4, asn: (typeof asn === "number" ? asn : null), org: org || null, markedAt: now });
    }
    while (list.length > PROXY_BASELINE_MAX) {
      var oldestK = 0;
      for (var k = 1; k < list.length; k++) {
        if ((list[k].markedAt || 0) < (list[oldestK].markedAt || 0)) oldestK = k;
      }
      list.splice(oldestK, 1);
    }
    saveDS();
  }

  function proxyStateText(state) {
    var m = { local: "本地在线", proxy: "代理在线", "unknown-ip": "出口未识别", unconfirmed: "未确认直连 IP", checking: "正在检测…", error: "代理状态未知" };
    return m[state] || "代理状态未知";
  }

  function proxySubText(st) {
    if (!st) return "";
    var ip = st.egressIp ? ("出口 " + st.egressIp) : "";
    if (st.state === "local") return ip + ((st.baselineEntry && st.baselineEntry.label) ? ("（" + st.baselineEntry.label + "）") : "");
    if (st.state === "proxy") {
      if (st.proxyOn && st.proxyFirst) return ip + " · 系统代理 " + st.proxyFirst;
      return ip + " · 出口不在直连名单";
    }
    if (st.state === "unknown-ip") return ip + " 不在直连名单，点我确认";
    if (st.state === "unconfirmed") return "首次运行，点我确认当前出口";
    if (st.state === "checking") return "";
    return "检测失败，点我重试";
  }

  function paintProxyBadge(st) {
    var badge = document.getElementById("yxProxyBadge");
    var sub = document.getElementById("yxProxySub");
    if (!badge) return;
    var state = (st && st.state) || "error";
    var map = {
      local: ["st-local", "本地在线"],
      proxy: ["st-proxy", "代理在线"],
      "unknown-ip": ["st-unknown-ip", "出口未识别"],
      unconfirmed: ["st-unconfirmed", "未确认直连 IP"],
      checking: ["st-checking", "正在检测…"],
      error: ["st-error", "代理状态未知"]
    };
    var m = map[state] || map.error;
    badge.className = "proxybadge " + m[0];
    var txt = badge.querySelector(".otxt");
    if (txt) txt.textContent = m[1];
    if (sub) sub.textContent = proxySubText(st);
  }

  var lastProxyState = null;
  var proxyChecking = false;
  var proxyCheckGen = 0; /* 检测代次：看门狗复位后迟到的旧结果不再动守卫 */
  var PROXY_CHECK_WATCHDOG_MS = 10000; /* 看门狗：一次检测超过 10 秒未回就判超时复位 */
  var proxyLoggedError = false;
  var lastProxyBaselineSig = "";
  var lastProxyConfirmIp = "";

  function renderProxySection(force) {
    var sec = el("yxProxySection");
    if (!sec) return;
    var st = lastProxyState;
    var setText = function (id, t) { var e = el(id); if (e) e.textContent = t; };
    if (!st) {
      setText("yxProxyStateText", "正在检测代理状态…");
      setText("yxProxyCheckedAt", "");
      return;
    }
    var stateLine = "当前状态：" + proxyStateText(st.state);
    if (st.state === "proxy" && st.splitTunnel) stateLine += "（该域名走了直连规则，但代理确实开着）";
    if (st.state === "proxy" && st.knownProxy) stateLine += "（出口在你标记过的代理名单里）";
    setText("yxProxyStateText", stateLine);
    setText("yxProxyCheckedAt", "最近一次检测：" + (st.checkedAt ? fmtTime(new Date(st.checkedAt)) : "—"));
    setText("yxProxySys", "系统代理：" + (st.proxyRaw ? st.proxyRaw : "—") + (st.proxyOn === true ? "（代理开）" : (st.proxyOn === false ? "（没配系统代理）" : "（没能解析）")));
    var reg = st.registry || {};
    var regText;
    if (reg.available) {
      regText = "注册表：ProxyEnable=" + (reg.proxyEnable == null ? "—" : reg.proxyEnable) + "，ProxyServer=" + (reg.proxyServer || "—") + (reg.autoConfigUrl ? ("，PAC 脚本：" + reg.autoConfigUrl) : "") + (reg.autoDetect === 1 ? "，WPAD 自动发现开" : "");
    } else {
      regText = "注册表：读取失败，已忽略";
    }
    setText("yxProxyReg", regText);
    var eg = "出口 IP：" + (st.egressIp || "没能测到");
    if (st.egressIp) {
      if (st.colo || st.loc) eg += "（落地 " + [st.colo, st.loc].filter(Boolean).join("/") + "）";
      if (st.asn) eg += " · AS" + st.asn + (st.org ? " " + st.org : "");
      if (st.warp === "on") eg += " · WARP 开着";
      if (st.baselineEntry && st.baselineEntry.label) eg += " · " + st.baselineEntry.label;
    }
    setText("yxProxyEgress", eg);
    var tunRow = el("yxProxyTunRow");
    if (tunRow) {
      if (st.tunHint) {
        tunRow.textContent = "检测到疑似 TUN 虚拟网卡（" + st.tunHint + "），系统代理信号关但出口异常时请留意";
        tunRow.classList.remove("hidden");
      } else {
        tunRow.classList.add("hidden");
      }
    }
    /* 基线列表：只在内容签名变了（或 force）时重建，不丢输入框焦点 */
    normalizeProxyBaseline();
    var sig = JSON.stringify(DS.proxyBaseline);
    var listEl = el("yxProxyBaselineList");
    if (listEl && (force || sig !== lastProxyBaselineSig)) {
      lastProxyBaselineSig = sig;
      var html = '<p class="desc" style="margin-top:4px">直连名单（' + DS.proxyBaseline.ips.length + ' 条，上限 20 条）：</p>';
      if (!DS.proxyBaseline.ips.length && !DS.proxyBaseline.knownProxyIps.length) {
        html += '<p class="desc">直连名单还是空的：确认一次当前出口 IP 就会记进来。</p>';
      } else {
        html += DS.proxyBaseline.ips.map(function (e) {
          return '<p class="desc">' + esc(e.ip) + (e.label ? "（" + esc(e.label) + "）" : "") + (e.asn ? " · AS" + e.asn + (e.org ? " " + esc(e.org) : "") : "") + (e.lastSeenAt ? " · 上次见到 " + esc(fmtTime(new Date(e.lastSeenAt))) : "") + ' <button type="button" class="btn" data-yx-del-ip="' + esc(e.ip) + '" style="padding:2px 8px">删除</button></p>';
        }).join("");
        if (DS.proxyBaseline.knownProxyIps.length) {
          html += '<p class="desc" style="margin-top:4px">标记过的代理出口（' + DS.proxyBaseline.knownProxyIps.length + ' 条）：</p>';
          html += DS.proxyBaseline.knownProxyIps.map(function (e) {
            return '<p class="desc">' + esc(e.ip) + ' · 代理出口' + (e.asn ? " · AS" + e.asn + (e.org ? " " + esc(e.org) : "") : "") + ' <button type="button" class="btn" data-yx-del-known="' + esc(e.ip) + '" style="padding:2px 8px">删除</button></p>';
          }).join("");
        }
      }
      listEl.innerHTML = html;
    }
    /* 确认行：当前出口 IP 不在基线里时才出现；IP 变了才重填默认 label，不打断用户正在改的字 */
    var row = el("yxProxyConfirmRow");
    if (row) {
      var show = !!(st.egressIp && !st.inBaseline && st.state !== "error");
      row.classList.toggle("hidden", !show);
      if (show && st.egressIp !== lastProxyConfirmIp) {
        lastProxyConfirmIp = st.egressIp;
        var lab = el("yxProxyLabel");
        if (lab) lab.value = suggestProxyLabel(st.asn);
      }
      if (!show) lastProxyConfirmIp = "";
    }
  }

  /* 刷新一次代理状态（opts.reload=true 时先重读系统代理配置）。
     状态变了才记日志、才重画；检测失败只记首次失败，不刷屏。
     1.3.5 看门狗：IPC 承诺永不结算时（主进程三处无超时 await，见 proxycheck.js），
     超过 10 秒仍未回就复位守卫、徽章画成“代理状态未知”，本次调用也随之结算为
     超时错误态，卡死自愈、可重试；迟到的旧结果若已有新检测在途则直接丢弃，不动守卫。 */
  function refreshProxyStatus(opts) {
    opts = opts || {};
    if (!NATIVE.getProxyStatus) return Promise.resolve(lastProxyState);
    if (proxyChecking) return Promise.resolve(lastProxyState);
    proxyChecking = true;
    var gen = ++proxyCheckGen;
    if (!opts.quiet) paintProxyBadge({ state: "checking" });
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (v) { if (done) return; done = true; resolve(v); };
      setTimeout(function () {
        if (proxyChecking && gen === proxyCheckGen) {
          proxyChecking = false;
          lastProxyState = { state: "error", reason: "check-timeout", error: "proxy-check-timeout", checkedAt: Date.now() };
          window.__yxProxyState = lastProxyState;
          paintProxyBadge(lastProxyState);
          renderProxySection(true);
          if (!proxyLoggedError) {
            log("代理检测超时（10 秒未返回），已复位，点徽章可重试", "warn");
            proxyLoggedError = true;
          }
          finish(lastProxyState);
        }
      }, PROXY_CHECK_WATCHDOG_MS);
      NATIVE.getProxyStatus({ reload: !!opts.reload, baseline: DS.proxyBaseline }).then(function (st) {
        if (gen !== proxyCheckGen) { finish(lastProxyState); return; }
        proxyChecking = false;
        if (!st || typeof st !== "object" || !st.state) { finish(lastProxyState); return; }
        var changed = !lastProxyState || lastProxyState.state !== st.state || lastProxyState.egressIp !== st.egressIp;
        lastProxyState = st;
        window.__yxProxyState = st;
        if (changed) {
          paintProxyBadge(st);
          renderProxySection(true);
          log("代理识别：状态 " + proxyStateText(st.state) + "（出口 " + (st.egressIp || "未知") + "）", st.state === "local" ? "ok" : "warn");
        } else {
          renderProxySection(false);
        }
        if (st.state === "error") {
          if (!proxyLoggedError) {
            log("代理检测失败：" + (st.error || st.egressError || "trace 拉不到"), "warn");
            proxyLoggedError = true;
          }
        } else {
          proxyLoggedError = false;
        }
        /* 出口在基线内时刷新 lastSeenAt（供 20 条上限淘汰最旧的用），防抖写回 */
        if (st.inBaseline && st.egressIp && DS.proxyBaseline && Array.isArray(DS.proxyBaseline.ips)) {
          for (var i = 0; i < DS.proxyBaseline.ips.length; i++) {
            if (DS.proxyBaseline.ips[i] && DS.proxyBaseline.ips[i].ip === st.egressIp) {
              DS.proxyBaseline.ips[i].lastSeenAt = Date.now();
              saveDS();
              break;
            }
          }
        }
        finish(st);
      }).catch(function () {
        if (gen !== proxyCheckGen) { finish(lastProxyState); return; }
        proxyChecking = false;
        finish(lastProxyState);
      });
    });
  }

  /* 开始优选门禁（btnRun 接线经这里走；无桥接时 index.html 直接走 runTest）。
     运行中点按 = 停止，直接走 runTest（它内部有停止分支），不弹确认；
     否则先 await 最新状态：本地在线直接跑，其余按状态弹原生确认框。 */
  window.__yxGateRunTest = function () {
    if (typeof runningNow === "function" && runningNow()) { runTest(); return; }
    if (!NATIVE.getProxyStatus || !NATIVE.confirmProxyRun) { runTest(); return; }
    refreshProxyStatus({ reload: true }).then(function (st) {
      if (!st || st.state === "local") { runTest(); return; }
      var variant = st.state === "proxy" ? "proxy" : (st.state === "error" ? "error" : "unknown");
      NATIVE.confirmProxyRun({ variant: variant, proxyRaw: st.proxyRaw, egressIp: st.egressIp, asn: st.asn, org: st.org, colo: st.colo, loc: st.loc }).then(function (res) {
        if (!res || !res.confirmed) { log("已取消本次优选（代理识别提醒）", "warn"); return; }
        if (res.rememberAsDirect && st.egressIp) {
          var label = proxyBaselineAdd(st.egressIp, "", st.asn, st.org);
          log("已把出口 " + st.egressIp + (label ? "（" + label + "）" : "") + " 记入直连名单", "ok");
          renderProxySection(true);
        }
        runTest();
      }).catch(function () { log("确认框调用失败，已取消本次优选", "err"); });
    });
  };

  /* 指示器点击：状态未知时点按 = 立即重测一次；否则跳到桌面版页“代理识别”区 */
  (function bindProxyBadge() {
    var go = function () {
      if (lastProxyState && lastProxyState.state === "error") { refreshProxyStatus({ reload: true }); return; }
      if (typeof goTab === "function") goTab("desktop");
      var sec = document.getElementById("yxProxySection");
      if (sec && sec.scrollIntoView) sec.scrollIntoView();
    };
    var badge = document.getElementById("yxProxyBadge");
    if (badge) badge.addEventListener("click", go);
    var sub = document.getElementById("yxProxySub");
    if (sub) sub.addEventListener("click", go);
  })();

  /* 下载段 429 轮换日志（1.3.17，P1-4）：主进程发 native:downloadLog，这里落进本轮日志 */
  if (NATIVE && typeof NATIVE.onDownloadLog === "function") {
    try { NATIVE.onDownloadLog(function (msg) { if (msg) log(msg, "warn"); }); } catch (e) { /* ignore */ }
  }

  /* 窗口获得焦点时全量检测一次（含 forceReloadProxyConfig）——用户切回来时最可能刚改过代理设置 */
  if (typeof window.addEventListener === "function") {
    window.addEventListener("focus", function () { refreshProxyStatus({ reload: true }); });
  }

  /* 60 秒轻量轮询：只做 resolveProxy + net.fetch trace，不调 forceReloadProxyConfig */
  setInterval(function () { refreshProxyStatus({ reload: false, quiet: true }); }, 60000);

  /* ================= 轻量金丝雀巡检（1.3.6） =================
     复用已有的「边缘池 + 定时器 + 质量库实时源」，不新建后端：
     到点只对边缘池里的 IP 每个复测 3 次；失败达到 canaryFails（默认 2）就淘汰出池，
     否则刷新样本时间继续留着；池子少于 3 个时自动拉一遍精选源补货（进候选池，
     下一轮优选带进来）。不弹窗、不写历史、不发通知、不自动推 DNS。 */
  var canaryBusy = false;
  window.__yxCanaryRun = function () {
    if (canaryBusy) return Promise.resolve(false);
    if (typeof runningNow === "function" && runningNow()) return Promise.resolve(false);
    var pool = (window.edgePool || []).slice();
    if (!pool.length) { log("金丝雀巡检：边缘池是空的，跳过（下一轮定时会跑全量补池）", "info"); return Promise.resolve(false); }
    var topN = Math.min(60, Math.max(1, DS.canaryTopN || 30));
    var targets = pool.slice(0, topN);
    var pf = (typeof portFilterVal === "function") ? portFilterVal() : DS.portFilter;
    var tmo = 3000;
    try { var ts = document.getElementById("timeoutSel"); if (ts) tmo = Math.min(10000, Math.max(500, Math.round(+ts.value) || 3000)); } catch (e) { /* ignore */ }
    var failsToDrop = Math.max(1, Math.min(3, DS.canaryFails || 2));
    canaryBusy = true;
    log("金丝雀巡检开始：复测边缘池 " + targets.length + " 个 IP（每个 3 次，" + failsToDrop + " 次失败淘汰）…");
    var idx = 0, done = 0, keptN = 0, dropped = [];
    var probe = window.probeOnce, resolvePort = window.resolveProbePort;
    if (typeof probe !== "function" || typeof resolvePort !== "function") {
      canaryBusy = false;
      log("金丝雀巡检跳过：渲染器没暴露 probeOnce / resolveProbePort", "warn");
      return Promise.resolve(false);
    }
    function lane() {
      if (idx >= targets.length) return Promise.resolve();
      var e = targets[idx++];
      var fails = 0, chain = Promise.resolve();
      for (var i = 0; i < 3; i++) {
        (function () {
          chain = chain.then(function () {
            return probe(e.ip, tmo, null, resolvePort(e, pf)).then(function (ms) { if (ms == null) fails++; });
          });
        })();
      }
      return chain.then(function () {
        done++;
        if (fails >= failsToDrop) dropped.push(e.ip);
        else { keptN++; e.att = 3; e.fail = fails; e.samples = []; e.at = new Date().toISOString(); }
        if (done % 10 === 0) log("金丝雀巡检进度 " + done + "/" + targets.length + "（已淘汰 " + dropped.length + "）", "info");
        return lane();
      });
    }
    var lanes = [];
    for (var k = 0; k < Math.min(5, targets.length); k++) lanes.push(lane());
    return Promise.all(lanes).then(function () {
      if (dropped.length) {
        window.edgePool = (window.edgePool || []).filter(function (e) { return dropped.indexOf(e.ip) < 0; });
      }
      canaryBusy = false;
      log("金丝雀巡检完成：复测 " + targets.length + " 个，保留 " + keptN + " 个，淘汰 " + dropped.length + " 个" +
        (dropped.length ? ("（" + dropped.slice(0, 10).join(", ") + (dropped.length > 10 ? " …" : "") + "）") : ""), dropped.length ? "warn" : "ok");
      var left = (window.edgePool || []).length;
      if (left < 3 && typeof window.autoLoadDefaultSources === "function") {
        log("金丝雀巡检：边缘池只剩 " + left + " 个，自动拉一遍精选源补货（下一轮优选会带进候选池）", "info");
        try { window.autoLoadDefaultSources(); } catch (e) { /* ignore */ }
      }
      if (typeof window.saveState === "function") { try { window.saveState(); } catch (e) { /* ignore */ } }
      return true;
    }).catch(function () { canaryBusy = false; return false; });
  };

  /* ================= 定时器 ================= */
  setInterval(function () {
    if (!DS.scheduleEnabled) return;
    if (runningNow()) return;
    if (!pool || pool.size === 0) return;
    var intervalMs = Math.max(1, DS.scheduleHours || 6) * 3600 * 1000;
    if (Date.now() - (DS.lastRunAt || 0) < intervalMs) return;
    /* 1.3.4：定时自动跑绝不弹窗——先查代理状态，不是本地在线就直接跳过
       本次并记一条日志（不调对话框、不跑、不动 lastRunAt，下个周期再试）；
       还没拿到过状态时同样跳过（fail-safe 朝警告一侧） */
    var go = function () {
      DS.lastRunAt = Date.now();
      saveDS();
      /* 1.3.6：开了轻量金丝雀巡检且边缘池非空 → 只复测边缘池，不跑全量；
         池子空了才跑一次全量补池。 */
      if (DS.canaryEnabled && (window.edgePool || []).length > 0 && typeof window.__yxCanaryRun === "function") {
        log("定时任务到点：轻量金丝雀巡检（边缘池 " + (window.edgePool || []).length + " 个）");
        window.__yxCanaryRun();
        return;
      }
      log("定时任务到点，开始自动优选" + (DS.canaryEnabled ? "（边缘池为空，先跑一次全量补池）" : "…"));
      runTest();
    };
    if (!NATIVE.getProxyStatus) { go(); return; }
    refreshProxyStatus({ reload: false }).then(function (st) {
      if (!st || st.state !== "local") {
        log("定时任务跳过：代理识别状态为" + proxyStateText(st ? st.state : "error") + "（出口 " + (st && st.egressIp ? st.egressIp : "未知") + "），不弹窗、不跑", "warn");
        return;
      }
      if (runningNow()) return;
      go();
    });
  }, 60000);

  /* ================= 桌面版设置页 ================= */
  function el(id) { return document.getElementById(id); }
  function val(id) { var e = el(id); return e ? e.value : ""; }
  function checked(id) { var e = el(id); return !!(e && e.checked); }

  function buildDesktopTab() {
    var v = el("view-desktop");
    if (!v) return;
    v.innerHTML =
      '<div class="pagehead"><h1>桌面版</h1></div>'
      + '<section class="panel"><h2>原生状态</h2>'
      + '<p class="desc" id="yxNativeStatus">正在确认原生桥接…</p>'
      + '<p class="desc">桌面版用本机原生代码探测：真实 TCP 建连延迟、TLS 握手耗时、/cdn-cgi/trace 追踪（colo/loc）、逐 IP 下载速度、真实丢包率。行内会多出 TCP / TLS / 落地节点标签，下载速度也不再拿线路速度顶数。</p>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">'
      + '<button type="button" class="btn" id="yxPauseBtn">暂停</button>'
      + '<button type="button" class="btn" id="yxTopNCopyBtn">复制前 10 个 IP</button>'
      + '<input type="number" id="yxTopN" value="10" min="1" max="100" style="width:80px" aria-label="复制前 N 个" />'
      + '</div>'
      + '<p class="desc" style="margin-top:8px">暂停：正在跑的探针跑完后停下，不再取新 IP，点「继续」恢复；停止还是用总览页的「停止」按钮。</p>'
      + '</section>'

      + '<section class="panel" id="yxProxySection"><h2>代理识别</h2>'
      + '<p class="desc" id="yxProxyStateText">正在检测代理状态…</p>'
      + '<p class="desc" id="yxProxyCheckedAt"></p>'
      + '<p class="desc" id="yxProxySys">系统代理：—</p>'
      + '<p class="desc" id="yxProxyReg">注册表：—</p>'
      + '<p class="desc" id="yxProxyEgress">出口 IP：—</p>'
      + '<p class="desc hidden" id="yxProxyTunRow"></p>'
      + '<div id="yxProxyBaselineList" style="margin-top:8px"></div>'
      + '<div id="yxProxyConfirmRow" class="hidden" style="margin-top:12px">'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">这个出口 IP 的名字</span><span class="b" style="display:block">如“家里联通”“公司电信”，默认按运营商填好，可改</span></span><input type="text" id="yxProxyLabel" style="width:160px" /></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">'
      + '<button type="button" class="btn grad" id="yxProxyConfirmBtn">这是我的直连 IP</button>'
      + '<button type="button" class="btn" id="yxProxyMarkProxyBtn">这是代理出口</button>'
      + '</div>'
      + '</div>'
      + '<p class="desc" style="margin-top:8px">测速必须在你自己的线路上跑。代理开着时，优选测出来的是代理线路。浏览器插件代理检测不到；公司 VPN / 全局 VPN 的出口确认后会进直连名单。</p>'
      + '</section>'

      + '<section class="panel"><h2>应用更新</h2>'
      + '<p class="desc">检查新版本：默认每天最多自动查一次，只查不下载；发现新版后由你确认再下载。下载完会先校验 SHA256，对不上就丢弃、绝不安装。桌面版是 portable 单文件：新版会下载到 portable exe 所在的文件夹（不是运行时的临时解压目录），关闭旧版后双击新文件启动（不是自动替换）。Android 版下载校验通过后会打开系统安装器，由你在系统界面确认安装，绝不静默安装。</p>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">更新清单地址</span><span class="b" style="display:block">默认 https://hym.hidns.vip/youxuan-desktop/updates.json（GitHub Pages）。换了自定义域名或套了自己的 CF 反代，把新地址填这里就行，不用换软件</span></span><input type="text" id="yxUpdateManifestUrl" style="width:320px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">下载镜像 / 加速前缀（可空）</span><span class="b" style="display:block">留空 = 清单里的 GitHub Releases 直链。填 https://加速站.example.com 当前缀拼接，或填 https://加速站.example.com/{url} 做占位替换。SHA256 校验照旧，镜像给了错文件照样丢弃</span></span><input type="text" id="yxUpdateMirror" placeholder="留空 = 直连" style="width:320px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">每天自动检查一次</span><span class="b" style="display:block">只查不下载；关掉就只在你点「检查更新」时查</span></span><input type="checkbox" id="yxAutoUpdateCheck" /></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">'
      + '<button type="button" class="btn" id="yxUpdateCheckBtn">检查更新</button>'
      + '<button type="button" class="btn grad" id="yxUpdateDownloadBtn" disabled>下载更新</button>'
      + '</div>'
      + '<div id="yxUpdateProgWrap" class="hidden" style="margin-top:10px">'
      + '<div class="progress-track"><div class="progress-fill" id="yxUpdateProgFill" style="width:0%"></div></div>'
      + '<p class="desc" id="yxUpdateProgText" style="margin-top:6px">等待下载…</p>'
      + '</div>'
      + '<p class="desc" id="yxUpdateStatus" style="margin-top:8px">还没检查过更新</p>'
      + '</section>'

      + '<section class="panel"><h2>保留过滤（跑完后才生效）</h2>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">丢包率上限（%）</span><span class="b" style="display:block">超过这个丢包率的不保留，0 = 不过滤（默认 15）</span></span><input type="number" id="yxLossCap" min="0" max="100" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">最低下载速度（Mbps）</span><span class="b" style="display:block">没有逐 IP 下载数据的按不达标处理，0 = 不过滤</span></span><input type="number" id="yxMinDl" min="0" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">屏蔽地区</span><span class="b" style="display:block">逗号分隔的地区码，如 US,FR；未知地区不屏蔽</span></span><input type="text" id="yxBlockRegions" placeholder="US,FR" style="width:160px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">允许地区（白名单）</span><span class="b" style="display:block">逗号分隔的地区码，如 HK,JP；留空 = 不限；未知地区不受白名单限制，黑名单优先</span></span><input type="text" id="yxAllowRegions" placeholder="HK,JP" style="width:160px" /></div>'
      + '</section>'

      + '<section class="panel"><h2>综合评分权重（网页版 v28 可调）</h2>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">抖动权重</span><span class="b" style="display:block">综合评分里抖动每毫秒折多少毫秒，默认 0.5</span></span><input type="number" id="yxWJit" min="0" max="5" step="0.1" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">丢包权重（ms/%）</span><span class="b" style="display:block">综合评分里每 1% 丢包折多少毫秒，默认 8</span></span><input type="number" id="yxWLoss" min="0" max="50" step="1" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">下载加分封顶（ms）</span><span class="b" style="display:block">下载速度折成的加分上限，默认 80（40Mbps 即封顶）</span></span><input type="number" id="yxWDlCap" min="0" max="200" step="10" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">探测端口（候选没自带端口时用）</span><span class="b" style="display:block">候选自带端口优先（如 1.2.3.4:2053），没写端口的探这里选的端口，都没写按 443；0 = 不限（按 443）。1.3.6 起桌面版是真的逐端口探测，非 443 端口失败只算该端口不通</span></span><select id="yxPortFilter"><option value="0">不限</option><option value="443">443</option><option value="8443">8443</option><option value="2053">2053</option><option value="2083">2083</option><option value="2087">2087</option><option value="2096">2096</option><option value="8080">8080</option><option value="8880">8880</option></select></div>'
      + '</section>'

      + '<section class="panel"><h2>下载段（第四段）</h2>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">精测后做逐 IP 下载测速</span><span class="b" style="display:block">关掉就是极速模式（只跑前三段）</span></span><input type="checkbox" id="yxDlStageEnabled" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">下载测速数量（保留前 N 个）</span><span class="b" style="display:block">只对保留名单里最快的前 N 个测下载</span></span><input type="number" id="yxDlStageTopN" min="0" max="100" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">每次下载字节数</span><span class="b" style="display:block">默认 5242880（5 MB）</span></span><input type="number" id="yxDlStageBytes" min="1048576" step="1048576" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">下载分片数</span><span class="b" style="display:block">Range 分片并行数，不支持 Range 时自动回退完整 GET</span></span><input type="number" id="yxDlStageShards" min="1" max="8" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">稳定性复测轮数</span><span class="b" style="display:block">下载测速通过的候选再短期复测几轮，算稳定性百分比（默认 1，0 = 关闭，最多 5）；只作展示与参考，不改保留名单、不改排序。黄色档位（60–89%）需设 ≥3 轮才可达，默认 1 轮只会出现 0% 或 100%</span></span><select id="yxStabRounds"><option value="0">0（关闭）</option><option value="1">1 轮</option><option value="2">2 轮</option><option value="3">3 轮</option><option value="4">4 轮</option><option value="5">5 轮</option></select></div>'
      + '</section>'

      + '<section class="panel" id="yxWsSection"><h2>WS 握手探测（桌面版专属）</h2>'
      + '<p class="desc">只对保留名单前 30 个做 WS 握手探测：SNI 用隧道域名、发空 VLESS 头（不发真实 UUID），看 101 或源站 400 判定可用；502/521 是隧道问题，不记 IP 不可用。浏览器做不了这个探测，所以只在桌面版有。</p>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">WS 探测 SNI（隧道域名）</span><span class="b" style="display:block">默认 aws.zupi.eu.cc；改成你自己的隧道域名</span></span><input type="text" id="yxWsSni" placeholder="aws.zupi.eu.cc" style="width:220px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">WS 探测路径</span><span class="b" style="display:block">默认 /vless-argo（活着的 Argo VLESS 路径；旧的 /vless-ws 已死）</span></span><input type="text" id="yxWsPath" placeholder="/vless-argo" style="width:220px" /></div>'
      + '</section>'

      + '<section class="panel"><h2>定时任务</h2>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">定时自动跑</span><span class="b" style="display:block">到点自动跑一次优选（应用开着才跑）</span></span><input type="checkbox" id="yxScheduleEnabled" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">间隔（小时）</span><span class="b" style="display:block">上次跑完后隔多久再跑</span></span><input type="number" id="yxScheduleHours" min="1" max="168" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">跑完自动推送 DNS</span><span class="b" style="display:block">只在手动预览并推送过一次之后才生效；分流模式不自动推</span></span><input type="checkbox" id="yxScheduleAutoPush" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">轻量金丝雀巡检</span><span class="b" style="display:block">定时到点不跑全量：只对边缘池里的 IP 各复测 3 次，失败的淘汰，池子见底自动拉精选源补货（纯应用内，无后端）。应用开着才跑</span></span><input type="checkbox" id="yxCanaryEnabled" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">每轮最多复测（个）</span><span class="b" style="display:block">默认 30，最多 60；边缘池为空时到点会跑一次全量补池</span></span><input type="number" id="yxCanaryTopN" min="1" max="60" /></div>'
      + '<p class="desc" id="yxScheduleState"></p>'
      + '</section>'

      + '<section class="panel"><h2>DNS 推送</h2>'
      + '<p class="desc">把最快 IP 写回 DNS。推送默认关闭；先点「读取现有记录」确认，再点「预览变更」看清改什么，最后点「立即推送」。密钥只存在本机，不会发到别处。</p>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">DNS 平台</span><span class="b" style="display:block">Cloudflare / DNSPod / 阿里云</span></span><select id="yxDnsProvider"><option value="cloudflare">Cloudflare</option><option value="dnspod">DNSPod</option><option value="aliyun">阿里云 DNS</option></select></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">Cloudflare API Token</span><span class="b" style="display:block">需要 Zone:DNS:Edit 权限</span></span><input type="password" id="yxCfToken" placeholder="只存本机" style="width:220px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">Cloudflare Zone ID</span><span class="b" style="display:block">域名在 Cloudflare 里的 Zone ID</span></span><input type="text" id="yxCfZoneId" placeholder="Zone ID" style="width:220px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">记录名</span><span class="b" style="display:block">如 yx（对应 yx.你的域名）；@ 表示根域名</span></span><input type="text" id="yxDnsRecordName" style="width:160px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">按运营商分流</span><span class="b" style="display:block">电信 / 联通 / 移动各一条记录（ct / cm / cu），每条可单独选 IP</span></span><input type="checkbox" id="yxDnsSplit" /></div>'
      + '<div id="yxSplitRows" class="hidden">'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">电信记录名</span></span><input type="text" id="yxDnsCtName" style="width:160px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">联通记录名</span></span><input type="text" id="yxDnsCmName" style="width:160px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">移动记录名</span></span><input type="text" id="yxDnsCuName" style="width:160px" /></div>'
      + '<p class="desc">分流的三条记录默认都用最快 IP；想按运营商分流，请在各运营商网络上分别跑一次、分别推送。</p>'
      + '</div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">Cloudflare 代理（橙云）</span><span class="b" style="display:block">打开后记录走 Cloudflare 代理</span></span><input type="checkbox" id="yxDnsProxied" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">DNSPod Token</span><span class="b" style="display:block">格式：ID,Token；域名填下面</span></span><input type="password" id="yxDnspodToken" placeholder="ID,Token" style="width:220px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">DNSPod 域名</span></span><input type="text" id="yxDnspodDomain" placeholder="如 example.com" style="width:220px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">阿里云 AccessKeyId</span></span><input type="text" id="yxAliyunKey" style="width:220px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">阿里云 AccessKeySecret</span></span><input type="password" id="yxAliyunSecret" style="width:220px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">阿里云域名</span></span><input type="text" id="yxAliyunDomain" placeholder="如 example.com" style="width:220px" /></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">'
      + '<button type="button" class="btn" id="yxDnsRead">读取现有记录</button>'
      + '<button type="button" class="btn grad" id="yxDnsPreview">预览变更</button>'
      + '<button type="button" class="btn" id="yxDnsPush" disabled>立即推送</button>'
      + '</div>'
      + '<div id="yxDnsPlan" style="margin-top:12px"></div>'
      + '</section>'

      + '<section class="panel"><h2>Telegram 通知</h2>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">跑完发 Telegram 通知</span></span><input type="checkbox" id="yxTgEnabled" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">Bot Token</span></span><input type="password" id="yxTgToken" placeholder="只存本机" style="width:220px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">Chat ID</span></span><input type="text" id="yxTgChatId" placeholder="如 123456789" style="width:160px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">自定义 API 地址（可选）</span><span class="b" style="display:block">自建反代或 Bot API 网关，留空用默认</span></span><input type="text" id="yxTgApiBase" placeholder="https://api.telegram.org" style="width:220px" /></div>'
      + '<button type="button" class="btn" id="yxTgTest">发送测试通知</button>'
      + '</section>'

      + '<section class="panel" id="yxWebdavSection"><h2>WebDAV 自动备份</h2>'
      + '<p class="desc">只备份「设置 + 最优 IP 列表」，不备份全量测速历史（历史结果里可能有几百条，没必要传）。设置里的 Token / 密码默认脱敏，备份文件不会包含 Cloudflare / DNS / Telegram 的密钥。地址、账号只存在本机。</p>'
      + '<p class="desc" style="border:1px solid rgba(245,184,76,.45);background:rgba(245,184,76,.10);border-radius:8px;padding:8px 10px">⚠ 脱敏边界（1.3.18 补明）：备份的设置是 DS 全量、只对形如 token / password / secret / key 的字段脱敏；<code>includeSecrets</code> 没有界面开关，只在 <code>config/app.json</code> 的 <code>webdav.includeSecrets</code> 里手工打开（打开后密钥会明文进备份，风险自负）。这两个行为都是已知 O 项（O-6 / O-7），没在本版改。</p>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">启用 WebDAV 备份</span><span class="b" style="display:block">手动点「立即备份」也受这个开关控制；关掉不影响优选</span></span><input type="checkbox" id="yxWebdavEnabled" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">WebDAV 地址</span><span class="b" style="display:block">如 https://dav.example.com/remote.php/dav/files/me/（只支持 http/https）</span></span><input type="text" id="yxWebdavUrl" placeholder="https://dav.example.com/..." style="width:320px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">用户名</span></span><input type="text" id="yxWebdavUser" style="width:200px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">密码 / 应用密码</span><span class="b" style="display:block">只存本机 desktop-settings.json</span></span><input type="password" id="yxWebdavPass" placeholder="只存本机" style="width:200px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">远端路径</span><span class="b" style="display:block">默认 youxuan/backup.json；目录要已存在</span></span><input type="text" id="yxWebdavRemotePath" style="width:260px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">跑完自动备份</span><span class="b" style="display:block">每轮优选正常跑完后按间隔备份一次（停止的轮次不触发）</span></span><input type="checkbox" id="yxWebdavAuto" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">自动备份间隔（小时）</span><span class="b" style="display:block">默认 24；距上次成功备份超过这个间隔才会再传</span></span><input type="number" id="yxWebdavIntervalHours" min="1" max="720" /></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">'
      + '<button type="button" class="btn grad" id="yxWebdavBtn">立即备份</button>'
      + '</div>'
      + '<p class="desc" id="yxWebdavStatus" style="margin-top:8px">还没备份过</p>'
      + '</section>'

      + '<section class="panel"><h2>配置导入 / 导出</h2>'
      + '<p class="desc">导出一份 JSON，里面是网页版设置与桌面版设置；导入时会先校验，网页版部分写回后刷新页面生效。</p>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<button type="button" class="btn" id="yxCfgExport">导出配置</button>'
      + '<button type="button" class="btn" id="yxCfgImport">导入配置</button>'
      + '</div>'
      + '</section>'

      + '<section class="panel principle"><h2>桌面版测速说明</h2>'
      + '<p>桌面版的延迟是真实 TCP 建连耗时（不是浏览器 fetch 计时），丢包率是 TCP 尝试失败次数 / 总尝试次数，下载速度是逐 IP 原生实测（Range 分片拉 speed.cloudflare.com 的文件），落地节点（colo）是追踪探测 /cdn-cgi/trace 直接读到的。同一批 IP 在不同网络上结果不同，测的时候别开代理/VPN。历史保留 30 天、最多 100 次。</p></section>';
    /* 1.3.6：没有对应原生桥接的分区不渲染入口（安卓：代理识别、WS 握手探测） */
    if (!HAS_PROXY) { var ps = el("yxProxySection"); if (ps) ps.style.display = "none"; }
    if (!HAS_WS) { var ws = el("yxWsSection"); if (ws) ws.style.display = "none"; }
    /* WebDAV 备份只在 Electron 主进程做（安卓桥接没有 webdavBackup），没有桥接就不渲染入口 */
    if (typeof NATIVE.webdavBackup !== "function") { var wd = el("yxWebdavSection"); if (wd) wd.style.display = "none"; }
    bindDesktopTab();
    syncDesktopInputs();
  }

  function syncDesktopInputs() {
    var set = function (id, v) { var e = el(id); if (e) e.value = v; };
    var setC = function (id, v) { var e = el(id); if (e) e.checked = !!v; };
    set("yxLossCap", DS.lossCap);
    set("yxMinDl", DS.minDl);
    set("yxBlockRegions", DS.blockRegions);
    set("yxAllowRegions", DS.allowRegions);
    set("yxWJit", DS.wJit);
    set("yxWLoss", DS.wLoss);
    set("yxWDlCap", DS.wDlCap);
    set("yxPortFilter", DS.portFilter);
    setC("yxDlStageEnabled", DS.dlStageEnabled);
    set("yxDlStageTopN", DS.dlStageTopN);
    set("yxDlStageBytes", DS.dlStageBytes);
    set("yxDlStageShards", DS.dlStageShards);
    set("yxStabRounds", DS.stabilityRounds);
    set("yxWsSni", DS.wsSni);
    set("yxWsPath", DS.wsPath);
    setC("yxScheduleEnabled", DS.scheduleEnabled);
    set("yxScheduleHours", DS.scheduleHours);
    setC("yxScheduleAutoPush", DS.scheduleAutoPush);
    setC("yxCanaryEnabled", DS.canaryEnabled);
    set("yxCanaryTopN", DS.canaryTopN);
    set("yxDnsProvider", DS.dnsProvider);
    set("yxCfToken", DS.cfToken);
    set("yxCfZoneId", DS.cfZoneId);
    set("yxDnsRecordName", DS.dnsRecordName);
    setC("yxDnsSplit", DS.dnsSplit);
    set("yxDnsCtName", DS.dnsCtName);
    set("yxDnsCmName", DS.dnsCmName);
    set("yxDnsCuName", DS.dnsCuName);
    setC("yxDnsProxied", DS.dnsProxied);
    set("yxDnspodToken", DS.dnspodToken);
    set("yxDnspodDomain", DS.dnspodDomain);
    set("yxAliyunKey", DS.aliyunKey);
    set("yxAliyunSecret", DS.aliyunSecret);
    set("yxAliyunDomain", DS.aliyunDomain);
    setC("yxTgEnabled", DS.telegramEnabled);
    set("yxTgToken", DS.telegramBotToken);
    set("yxTgChatId", DS.telegramChatId);
    set("yxTgApiBase", DS.telegramApiBaseUrl);
    set("yxUpdateManifestUrl", DS.updateManifestUrl);
    set("yxUpdateMirror", DS.updateMirror || "");
    setC("yxAutoUpdateCheck", DS.autoUpdateCheck);
    set("yxRouteConc", DS.routeConcurrency || 4);
    set("yxRouteProto", DS.routeProtocol === "tcp" ? "tcp" : "icmp");
    /* 1.3.17：WebDAV 备份（只备设置 + 最优 IP 列表） */
    setC("yxWebdavEnabled", DS.webdavEnabled);
    set("yxWebdavUrl", DS.webdavUrl || "");
    set("yxWebdavUser", DS.webdavUser || "");
    set("yxWebdavPass", DS.webdavPass || "");
    set("yxWebdavRemotePath", DS.webdavRemotePath || "youxuan/backup.json");
    setC("yxWebdavAuto", DS.webdavAuto);
    set("yxWebdavIntervalHours", DS.webdavIntervalHours || 24);
    var wst = el("yxWebdavStatus");
    if (wst) wst.textContent = DS.webdavLastAt ? ("上次成功备份：" + fmtTime(new Date(DS.webdavLastAt))) : "还没备份过";
    set("yxHuntLine", DS.huntLine || "联通家宽");
    set("yxHuntPeriod", DS.huntPeriod || "晚高峰");
    /* 1.3.8：读回已保存的测量明细后刷新记录表（安卓没有这张表，typeof 兑底） */
    try { if (typeof renderHuntTable === "function") renderHuntTable(); } catch (e) { /* ignore */ }
    var split = el("yxSplitRows");
    if (split) split.classList.toggle("hidden", !DS.dnsSplit);
    var st = el("yxScheduleState");
    if (st) {
      st.textContent = DS.scheduleEnabled
        ? ("已开启，每 " + (DS.scheduleHours || 6) + " 小时" + (DS.canaryEnabled ? "做一次轻量金丝雀巡检（只复测边缘池）" : "跑一次全量") + "；上次跑完：" + (DS.lastRunAt ? fmtTime(new Date(DS.lastRunAt)) : "还没跑过") + (DS.canaryEnabled ? ("；边缘池当前 " + ((window.edgePool || []).length) + " 个") : ""))
        : "未开启";
    }
    var ns = el("yxNativeStatus");
    if (ns) {
      ns.textContent = "原生桥接：" + (PLATFORM === "android" ? "Android（Capacitor 原生插件）" : "Electron（主进程）")
        + " · 真实 TCP 探测已启用 · 设置存在本机，不会上传";
    }
    /* v1.3.1：桌面版页改了参数，总览面板跟着变（互为镜像；渲染器里的 __yxSyncOverviewParams 按 DS 回填） */
    if (typeof window.__yxSyncOverviewParams === "function") {
      try { window.__yxSyncOverviewParams(); } catch (e) { /* ignore */ }
    }
  }

  function readDesktopInputs() {
    var num = function (id, def) { var v = +val(id); return isNaN(v) ? def : v; };
    DS.lossCap = Math.min(100, Math.max(0, num("yxLossCap", 15)));
    DS.minDl = Math.max(0, num("yxMinDl", 0));
    DS.blockRegions = val("yxBlockRegions").trim();
    DS.allowRegions = val("yxAllowRegions").trim();
    DS.wJit = Math.min(5, Math.max(0, num("yxWJit", 0.5)));
    DS.wLoss = Math.min(50, Math.max(0, num("yxWLoss", 8)));
    DS.wDlCap = Math.min(200, Math.max(0, num("yxWDlCap", 80)));
    DS.portFilter = Math.min(65535, Math.max(0, Math.round(num("yxPortFilter", 443))));
    DS.dlStageEnabled = checked("yxDlStageEnabled");
    DS.dlStageTopN = Math.min(100, Math.max(0, num("yxDlStageTopN", 10)));
    DS.dlStageBytes = Math.max(1048576, num("yxDlStageBytes", 5242880));
    DS.dlStageShards = Math.min(8, Math.max(1, num("yxDlStageShards", 4)));
    DS.stabilityRounds = Math.min(5, Math.max(0, Math.round(num("yxStabRounds", 1))));
    DS.webdavEnabled = checked("yxWebdavEnabled");
    DS.webdavUrl = val("yxWebdavUrl").trim();
    DS.webdavUser = val("yxWebdavUser").trim();
    DS.webdavPass = val("yxWebdavPass");
    DS.webdavRemotePath = val("yxWebdavRemotePath").trim() || "youxuan/backup.json";
    DS.webdavAuto = checked("yxWebdavAuto");
    DS.webdavIntervalHours = Math.min(720, Math.max(1, Math.round(num("yxWebdavIntervalHours", 24))));
    DS.wsSni = val("yxWsSni").trim() || "aws.zupi.eu.cc";
    var wsPath = val("yxWsPath").trim();
    DS.wsPath = (wsPath && wsPath.charAt(0) === "/") ? wsPath : "/vless-argo";
    DS.scheduleEnabled = checked("yxScheduleEnabled");
    DS.scheduleHours = Math.min(168, Math.max(1, num("yxScheduleHours", 6)));
    DS.scheduleAutoPush = checked("yxScheduleAutoPush");
    DS.canaryEnabled = checked("yxCanaryEnabled");
    DS.canaryTopN = Math.min(60, Math.max(1, num("yxCanaryTopN", 30)));
    DS.dnsProvider = val("yxDnsProvider") || "cloudflare";
    DS.cfToken = val("yxCfToken").trim();
    DS.cfZoneId = val("yxCfZoneId").trim();
    DS.dnsRecordName = val("yxDnsRecordName").trim() || "yx";
    DS.dnsSplit = checked("yxDnsSplit");
    DS.dnsCtName = val("yxDnsCtName").trim() || "ct.yx";
    DS.dnsCmName = val("yxDnsCmName").trim() || "cm.yx";
    DS.dnsCuName = val("yxDnsCuName").trim() || "cu.yx";
    DS.dnsProxied = checked("yxDnsProxied");
    DS.dnspodToken = val("yxDnspodToken").trim();
    DS.dnspodDomain = val("yxDnspodDomain").trim();
    DS.aliyunKey = val("yxAliyunKey").trim();
    DS.aliyunSecret = val("yxAliyunSecret").trim();
    DS.aliyunDomain = val("yxAliyunDomain").trim();
    DS.telegramEnabled = checked("yxTgEnabled");
    DS.telegramBotToken = val("yxTgToken").trim();
    DS.telegramChatId = val("yxTgChatId").trim();
    DS.telegramApiBaseUrl = val("yxTgApiBase").trim();
    DS.updateManifestUrl = val("yxUpdateManifestUrl").trim() || "https://hym.hidns.vip/youxuan-desktop/updates.json";
    DS.updateMirror = val("yxUpdateMirror").trim();
    DS.autoUpdateCheck = checked("yxAutoUpdateCheck");
    DS.routeConcurrency = (window.__yxHunt ? window.__yxHunt.normalizeConcurrency(val("yxRouteConc"), 5) : 4);
    DS.routeProtocol = val("yxRouteProto") === "tcp" ? "tcp" : "icmp";
    DS.huntLine = val("yxHuntLine") || "联通家宽";
    DS.huntPeriod = val("yxHuntPeriod") || "晚高峰";
    saveDS();
  }

  /* ================= 应用更新 ================= */
  var pendingUpdate = null; /* 查到的新版：{latestVersion, downloadUrl, sha256, releaseNotes} */

  function setUpdateStatus(text) {
    var e = el("yxUpdateStatus");
    if (e) e.textContent = text; /* textContent，不拼 HTML：releaseNotes 是清单里的任意文本 */
  }

  /* 1.3.6：下载进度（主进程 onProgress → preload onUpdateProgress → 这里画进度条）。
     没有 total 时按 100 MB 估个大概宽度，文字仍只报已下载字节，不编总量。 */
  var unsubUpdateProgress = null;
  function setUpdateProgress(received, total) {
    var wrap = el("yxUpdateProgWrap"), fill = el("yxUpdateProgFill"), txt = el("yxUpdateProgText");
    if (wrap) wrap.classList.remove("hidden");
    var got = Math.max(0, +received || 0);
    var tot = (typeof total === "number" && isFinite(total) && total > 0) ? total : null;
    var pct = tot ? Math.min(100, Math.round(got / tot * 100)) : Math.min(95, Math.round(got / (100 * 1048576) * 100));
    if (fill) fill.style.width = pct + "%";
    if (txt) txt.textContent = "已下载 " + (got / 1048576).toFixed(1) + " MB" + (tot ? (" / " + (tot / 1048576).toFixed(1) + " MB（" + pct + "%）") : "");
  }
  function stopUpdateProgress() {
    if (typeof unsubUpdateProgress === "function") { try { unsubUpdateProgress(); } catch (e) { /* ignore */ } }
    unsubUpdateProgress = null;
  }

  function updateFileNameFor(res) {
    var base = "";
    try {
      var parts = String(res.downloadUrl || "").split("/");
      base = parts[parts.length - 1].split("?")[0].split("#")[0];
    } catch (e) { base = ""; }
    if (base) return base;
    return PLATFORM === "android"
      ? ("youxuan-optimizer-" + res.latestVersion + ".apk")
      : ("youxuan-desktop-" + res.latestVersion + ".exe");
  }

  function runUpdateCheck(manual) {
    if (!NATIVE.checkUpdate) { setUpdateStatus("当前版本不支持检查更新"); return Promise.resolve(); }
    setUpdateStatus("正在检查更新…");
    return NATIVE.checkUpdate(DS.updateManifestUrl).then(function (res) {
      if (!res || !res.ok) {
        setUpdateStatus("检查失败：" + (res && res.error ? res.error : "未知") + "。清单地址可能还没部署，或网络不通。");
        log("检查更新失败：" + (res && res.error ? res.error : "未知"), "err");
        return;
      }
      /* B10：只在检查成功时写 lastUpdateCheckAt——一次瞬时失败不再压住 24 小时自动检查 */
      DS.lastUpdateCheckAt = Date.now();
      saveDS();
      if (!res.updateAvailable) {
        pendingUpdate = null;
        var dl = el("yxUpdateDownloadBtn");
        if (dl) dl.disabled = true;
        setUpdateStatus("已是最新版（当前 " + res.currentVersion + "，最新 " + res.latestVersion + "）");
        if (manual) log("检查更新：已是最新版 " + res.currentVersion, "ok");
        return;
      }
      pendingUpdate = res;
      var dlBtn = el("yxUpdateDownloadBtn");
      if (dlBtn) dlBtn.disabled = false;
      var notes = res.releaseNotes ? "\n更新内容：" + res.releaseNotes : "";
      setUpdateStatus("发现新版 " + res.latestVersion + "（当前 " + res.currentVersion + "）" + notes + "\n点「下载更新」开始下载，下载完会校验 SHA256。");
      log("发现新版 " + res.latestVersion + "（当前 " + res.currentVersion + "）", "ok");
    }).catch(function () {
      setUpdateStatus("检查失败：网络错误");
    });
  }

  function downloadPendingUpdate() {
    if (!pendingUpdate) { toast("先点「检查更新」"); return; }
    if (!NATIVE.downloadUpdate) { toast("当前版本不支持下载更新"); return; }
    var btn = el("yxUpdateDownloadBtn");
    if (btn) btn.disabled = true;
    setUpdateStatus("正在下载 " + pendingUpdate.latestVersion + "…（下载完会校验 SHA256，对不上就丢弃）");
    setUpdateProgress(0, null);
    stopUpdateProgress();
    if (typeof NATIVE.onUpdateProgress === "function") {
      unsubUpdateProgress = NATIVE.onUpdateProgress(function (p) { setUpdateProgress(p && p.received, p && p.total); });
    }
    NATIVE.downloadUpdate({
      downloadUrl: pendingUpdate.downloadUrl,
      sha256: pendingUpdate.sha256,
      fileName: updateFileNameFor(pendingUpdate),
      mirrorPrefix: DS.updateMirror || ""
    }).then(function (res) {
      stopUpdateProgress();
      if (res && res.ok) {
        if (PLATFORM === "android") {
          setUpdateStatus("新版已下载并校验通过，正在打开系统安装器…请在系统界面确认安装（不会静默安装）。");
        } else {
          setUpdateStatus("新版已下载到：" + (res.path || "当前 exe 旁边") + "。请关闭当前版本，再双击新文件启动。");
        }
        log("更新已下载并校验通过：" + (res.path || ""), "ok");
      } else {
        setUpdateStatus("下载/校验失败：" + (res && res.error ? res.error : "未知") + "。文件已丢弃，没有安装任何东西。");
        log("更新下载失败：" + (res && res.error ? res.error : "未知"), "err");
        if (btn) btn.disabled = false;
      }
    }).catch(function () {
      stopUpdateProgress();
      setUpdateStatus("下载失败：网络错误。文件已丢弃，没有安装任何东西。");
      if (btn) btn.disabled = false;
    });
  }

  /* ================= 去程路由（原生 traceroute / nexttrace，桌面版专属） =================
     只有存在 NATIVE.routeTrace（Electron preload）时才启用；网页版 / 安卓没有这个桥接，
     结果行里的路由按钮不渲染、这里整段也不跑（安全兜底，不报错）。
     口径：一律叫「去程路由」——测的是本机 → 目标 IP 这一段，回程测不到。 */

  var routeOrder = []; /* 展示顺序（IP） */
  var routeResults = {}; /* ip -> trace 结果 */
  var routeRunning = false;
  var routeCancel = false; /* 1.3.7：用户点了「停止」——不再开新 trace，在飞的跑完 */
  var ROUTE_TOP_DEFAULT = 10;
  var ROUTE_CONC_DEFAULT = 4;

  window.__yxRouteReady = typeof NATIVE.routeTrace === "function";

  /* 1.3.7 狩猎辅助（并发池 / 记录表 / P0 预设）在 tracehunt.js 里；没加载就退回串行 */
  function huntModule() {
    return (typeof window !== "undefined" && window.__yxHunt) ? window.__yxHunt : null;
  }

  /* rule C 徽标：high / 单跳 / 低置信 / 无 */
  function ruleCBadgeHtml(rc) {
    if (!rc) return "";
    var cls = "none", text = "rule C —", tip = "";
    if (rc.confidence === "high") { cls = "high"; text = "rule C high"; }
    else if (rc.confidence === "transit_single_hop") { cls = "single"; text = "rule C 单跳"; }
    else if (rc.confidence === "low_confidence") { cls = "low"; text = "rule C 低置信"; }
    else if (rc.hit) { cls = "single"; text = "rule C 命中"; }
    else { text = "rule C 未命中"; }
    tip = (rc.reasons || []).join("；");
    return '<span class="rulecbadge ' + cls + '" title="' + esc(tip) + '">' + esc(text) + "</span>";
  }

  function routeStatus(text) {
    var e = el("yxRouteStatus");
    if (e) e.textContent = text || "";
  }

  function routeCarrierName(c) {
    return c === "ct" ? "电信" : (c === "cu" ? "联通" : (c === "cm" ? "移动" : ""));
  }

  function routeSourceName(src) {
    if (src === "segment") return "已知网段";
    if (src === "asn") return "ASN";
    if (src === "org") return "运营商名称";
    if (src === "lookup") return "在线查询";
    return "ASN";
  }

  function routeTagHtml(h) {
    if (!h || !h.ip) return "";
    var label = h.label || (h.asn ? ("AS" + h.asn) : "");
    if (!label) return "";
    var cls = h.tier === "premium" ? "prem" : (h.tier === "backbone" ? "back" : "other");
    var name = routeCarrierName(h.carrier);
    var tip = (name ? name + " " : "") + label + "（依据：" + routeSourceName(h.source) + (h.asn ? "，AS" + h.asn : "") + "）";
    return '<span class="routetag ' + cls + '" title="' + esc(tip) + '">' + esc((name ? name + " " : "") + label) + "</span>";
  }

  function routeCardHtml(ip) {
    var r = routeResults[ip];
    if (!r) return "";
    var head = '<div><span class="rcip">' + esc(ip) + "</span>";
    if (r.loading) {
      head += ' <span class="routehint">正在追踪…（最多 45 秒）</span>';
    } else if (r.cancelled) {
      head += ' <span class="routehint" style="color:var(--dim)">未验（已停止）</span>';
    } else if (!r.ok) {
      head += ' <span class="routehint" style="color:var(--bad)">追踪失败：' + esc(routeErrorText(r.error)) + "</span>";
    } else {
      head += ' <span class="routehint">' + esc(r.method || "") + " · " + (r.protocol === "tcp" ? "TCP" : "ICMP") + " · " + ((r.hops || []).length) + " 跳 · "
        + (Math.round((r.elapsedMs || 0) / 100) / 10) + " 秒 · 去程（本机 → 该 IP）</span>";
      if (r.ruleC) head += " " + ruleCBadgeHtml(r.ruleC);
      /* 1.3.10：目标自己没回应时，面板明确标「未达终点」，不让网关/中途跳的延迟
         被误读成终点延迟（终点延迟只认目标 IP 那一跳）。 */
      var HH = huntModule();
      if (HH && typeof HH.lastHopMs === "function" && HH.lastHopMs(r.hops, r.target || ip) == null) {
        head += ' <span class="routehint" style="color:var(--warn)" title="路由里没有目标 IP 的应答：终点延迟按「—」计，不把网关/中途跳当终点">未达终点</span>';
      }
    }
    head += "</div>";
    if (r.loading || r.cancelled || !r.ok) return '<div class="routecard" id="yxRouteC_' + esc(ip) + '">' + head + "</div>";
    var hops = (r.hops || []).map(function (h) {
      if (!h.ip) {
        return '<span class="hop">' + h.idx + ' <em>*</em></span>';
      }
      return '<span class="hop">' + h.idx + ' <em>' + esc(h.ip) + "</em> " + (h.ms == null ? "" : esc(h.ms + "ms")) + " " + routeTagHtml(h) + "</span>";
    }).join("");
    var note = '<div class="routehint" style="margin-top:6px">' + esc(r.summary || "") + "</div>";
    if (r.ruleC && r.ruleC.reasons && r.ruleC.reasons.length) {
      note += '<div class="routehint">rule C：' + esc(r.ruleC.reasons.join("；")) + "</div>";
    }
    if (r.degraded) note += '<div class="routehint" style="color:var(--warn)">' + esc(r.degraded) + "</div>";
    if (r.lookupSkipped > 0) note += '<div class="routehint">有 ' + r.lookupSkipped + " 跳超出在线查询预算，ASN 未判定（不影响路径本身）</div>";
    return '<div class="routecard" id="yxRouteC_' + esc(ip) + '">' + head + '<div class="hopline">' + (hops || '<span class="hop">没有收到任何应答（目标可能禁 ICMP/traceroute）</span>') + "</div>" + note + "</div>";
  }

  function routeErrorText(code) {
    var m = {
      "bad-target": "目标不合法",
      "no-route-tool": "本机找不到 nexttrace / tracert / traceroute（Windows 自带 tracert，macOS 自带 traceroute；Linux 需要先装 traceroute 或 nexttrace）",
      "trace-failed": "追踪命令报错（可能没有权限发 ICMP）",
      "empty-output": "命令没输出任何跳（目标可能禁 ICMP/traceroute）",
      "tcp-needs-nexttrace": "TCP 模式需要 nexttrace：当前没检测到，系统自带 tracert/traceroute 不支持 TCP。请先安装 nexttrace（winget install nxtrace.nexttrace）或把「探测」切回 ICMP（没有降级成 ICMP，这是故意的）",
      "tcp-no-output": "TCP 模式没拿到任何跳（nexttrace 可能缺权限、目标不回 TCP 443）；不会自动降级成 ICMP，可切回 ICMP 再试",
      "route-error": "主进程异常"
    };
    var key = String(code || "").split(":")[0];
    return m[key] ? (m[key] + (String(code).indexOf(":") > 0 ? "（" + String(code).split(":").slice(1).join(":") + "）" : "")) : String(code || "未知");
  }

  function renderRouteOut() {
    var out = el("yxRouteOut");
    if (!out) return;
    if (!routeOrder.length) { out.innerHTML = ""; try { renderHuntTable(); } catch (e) { /* ignore */ } return; }
    out.innerHTML = routeOrder.map(routeCardHtml).join("");
    /* 1.3.8：每验完一条就把记录表（含聚合的抖动 / 命中次数）刷新一次 */
    try { renderHuntTable(); } catch (e) { /* ignore */ }
  }
  function upsertRoute(ip, value) {
    if (!routeResults[ip]) routeOrder.push(ip);
    routeResults[ip] = value;
    window.__yxRouteResults = routeResults; /* 1.3.18：证据分级面板要读逐跳结果 */
    renderRouteOut();
  }

  /* 1.3.10：探测协议。面板上的选择同时作用于单 IP 验路由与狩猎面板批量验路由。
     找不到元素（安卓 / 旧包）时按 icmp，保持旧行为。 */
  function routeProtocol() {
    return val("yxRouteProto") === "tcp" ? "tcp" : "icmp";
  }

  function routeRequest(ip) {
    upsertRoute(ip, { loading: true });
    return NATIVE.routeTrace(ip, { maxHops: 18, lookupBudgetMs: 6000, protocol: routeProtocol() }).then(function (res) {
      var r = res || { ok: false, error: "route-error" };
      /* 1.3.8：先记测量明细再刷新面板/记录表，保证表格里立刻能看到这一条 */
      recordHuntSample(ip, r);
      upsertRoute(ip, r);
      return res;
    }).catch(function () {
      var r = { ok: false, error: "route-error" };
      recordHuntSample(ip, r);
      upsertRoute(ip, r);
      return r;
    });
  }

  /* 单行「验路由」：只验这一个 IP，结果落在同一个面板里 */
  window.__yxTraceRoute = function (ip) {
    if (!window.__yxRouteReady) { toast("当前端不支持原生路由追踪"); return Promise.resolve(null); }
    if (!ip) return Promise.resolve(null);
    var bar = el("yxRouteBar");
    if (bar) bar.style.display = "";
    if (bar) { try { bar.scrollIntoView({ block: "nearest" }); } catch (e) { /* ignore */ } }
    routeStatus("正在验 " + ip + " 的去程路由…");
    return routeRequest(ip).then(function (res) {
      routeStatus(ip + " · " + (res && res.ok ? (res.summary || "已验完") : ("失败：" + routeErrorText(res && res.error))));
      var card = el("yxRouteC_" + ip);
      if (card) { try { card.scrollIntoView({ block: "center" }); } catch (e) { /* ignore */ } }
      return res;
    });
  };

  /* 一键验 Top N：按当前保留名单（延迟升序）验，1.3.7 起可配 1–5 路并发（默认 4）。
     并发只影响“同时跑几条”，展示顺序固定成保留名单顺序——完成先后不影响面板顺序。
     点「停止」不再开新的，在飞的跑完；没开跑的标「未验（已停止）」，已验完的结果保留。 */
  function traceTop() {
    if (!window.__yxRouteReady) { toast("当前端不支持原生路由追踪"); return Promise.resolve(); }
    if (routeRunning) { toast("正在验路由，等这一轮跑完"); return Promise.resolve(); }
    var H = huntModule();
    var n = H ? H.normalizeTopN(val("yxRouteTopN")) : ROUTE_TOP_DEFAULT;
    var EP = window.__yxEdgePlan;
    var base = keptResults();
    var list = EP ? EP.traceableTop(base, n) : base.slice(0, n);
    if (!list.length) { toast("还没有可验的结果，先跑一次优选"); return Promise.resolve(); }
    return traceList(list.map(function (x) { return x.ip; }));
  }

  /* 验一个明确的 IP 列表（保留名单 Top N / P0 46 条都走这里） */
  function traceList(ips) {
    if (!window.__yxRouteReady) { toast("当前端不支持原生路由追踪"); return Promise.resolve(); }
    if (routeRunning) { toast("正在验路由，等这一轮跑完"); return Promise.resolve(); }
    var H = huntModule();
    var list = (ips || []).map(function (ip) { return { ip: ip }; });
    if (!list.length) return Promise.resolve();
    var conc = H ? H.normalizeConcurrency(val("yxRouteConc") || DS.routeConcurrency, list.length) : 1;
    routeRunning = true;
    routeCancel = false;
    var btn = el("yxRouteTopBtn");
    var stopBtn = el("yxRouteStopBtn");
    if (btn) btn.disabled = true;
    if (stopBtn) stopBtn.disabled = false;

    /* 顺序一致：先按列表固定展示顺序，并把旧结果留着（同一个 IP 不闪空） */
    var prev = routeResults;
    routeResults = {};
    routeOrder = list.map(function (item) { return item.ip; });
    routeOrder.forEach(function (ip) {
      routeResults[ip] = prev[ip] && !prev[ip].loading ? prev[ip] : { loading: true };
    });
    renderRouteOut();

    var total = list.length;
    var doneCount = 0;
    function runOne(item) {
      if (routeCancel) return Promise.resolve({ ok: false, error: "cancelled", cancelled: true });
      return routeRequest(item.ip);
    }
    var runner = H ? H.runPool(list, runOne, {
      concurrency: conc,
      shouldStop: function () { return routeCancel; },
      onDone: function () {
        doneCount += 1;
        routeStatus((routeCancel ? "正在停止，已跑完 " : "正在验 ") + doneCount + "/" + total);
      },
    }) : null;
    var job;
    if (runner) {
      job = runner;
    } else {
      /* 没加载 tracehunt.js（旧包/手改）时退回串行，不能因此不能验 */
      var i = 0;
      job = new Promise(function (resolve) {
        function next() {
          if (routeCancel || i >= list.length) { resolve({ stopped: routeCancel, completed: i }); return; }
          routeStatus("正在验 " + (i + 1) + "/" + total + "：" + list[i].ip);
          routeRequest(list[i++].ip).then(next);
        }
        next();
      });
    }
    return job.then(function (res) {
      routeRunning = false;
      if (btn) btn.disabled = false;
      if (stopBtn) stopBtn.disabled = true;
      /* 收尾对齐（1.3.9 抽到 tracehunt.js 的 finishRouteRun，行为级可测）：
         没轮到的条目显式标成「未验（已停止）」；worker 同步抛错时 runPool 只在
         results[i] 里放 {__error}，这种要标成「追踪失败」并补记一条样本，不能
         误标成用户停的「未验」（1.3.8 终审 P3）；中途停止时本轮没轮到的行不能
         留上一轮旧值（§九 9.4：没开跑的条目在 results 里是 undefined，开跑后立刻
         因取消短路的条目是 {cancelled:true}，串行退路用 completed 序号判断）。 */
      if (H && typeof H.finishRouteRun === "function") {
        var fin = H.finishRouteRun(routeOrder, routeResults, res, { cancelled: routeCancel });
        routeResults = fin.results;
        fin.samples.forEach(function (x) { recordHuntSample(x.ip, x.result); });
      } else {
        /* 没加载 tracehunt.js（旧包/手改）时的兜底：与 finishRouteRun 同口径——
           取消时本轮没跑到的条目（序号 >= completed）一律清成「未验（已停止）」，
           连上一轮留下的旧值也清掉；正常跑完还停在 loading 的按取消处理。
           1.3.10（1.3.9 终审 P3 D4）：旧代码只看 !loading，取消时会把上一轮的旧
           结果当成这轮验过的留在面板里。 */
        var doneN = (res && typeof res.completed === "number") ? res.completed : routeOrder.length;
        routeOrder.forEach(function (ip, i) {
          var rr = routeResults[ip];
          if (routeCancel && i >= doneN) {
            routeResults[ip] = { ok: false, error: "cancelled", cancelled: true };
            return;
          }
          if (rr && rr.loading) routeResults[ip] = { ok: false, error: "cancelled", cancelled: true };
        });
      }
      renderRouteOut();
      /* 1.3.18：routeTargetHit 优先排序——真正到达目标的 trace 排前面（同组内保持原顺序），
         只影响展示顺序，不改任何测量值。 */
      var hitOrder = [], missOrder = [];
      routeOrder.forEach(function (ip) {
        var rr = routeResults[ip];
        var hit = !!(rr && rr.ok && (rr.targetHit === true || (Array.isArray(rr.hops) && rr.hops.some(function (h) { return h && h.ip === ip; }))));
        (hit ? hitOrder : missOrder).push(ip);
      });
      routeOrder = hitOrder.concat(missOrder);
      renderRouteOut();
      var completed = (res && typeof res.completed === "number") ? res.completed : total;
      var failed = routeOrder.filter(function (ip) { return routeResults[ip] && routeResults[ip].ok === false && !routeResults[ip].cancelled; }).length;
      routeStatus((routeCancel ? "已停止：跑完 " + completed + "/" + total : "已验完 " + total + " 个 IP 的去程路由")
        + (failed ? "，失败 " + failed + " 个" : "")
        + (routeCancel && completed < total ? "；未验的保留在面板里，可再点一次" : ""));
      return res;
    });
  }

  /* ================= 狩猎记录表（1.3.7） ================= */

  function huntMeta() {
    return {
      line: val("yxHuntLine") || DS.huntLine || "联通家宽",
      period: val("yxHuntPeriod") || DS.huntPeriod || "晚高峰",
      session: DS.huntSessionAt || 0,
    };
  }

  /* 1.3.8：本机持久化的测量明细（DS.huntSamples）。读回来时先清洗一遍，
     避免旧版本/手改的设置文件里的坏条目把聚合弄崩。 */
  function huntSamples() {
    var H = huntModule();
    var raw = Array.isArray(DS.huntSamples) ? DS.huntSamples : [];
    return H ? H.normalizeSamples(raw) : raw;
  }

  /* 一条追踪完成后记样本；loading / 取消的不记（它们不是一次真实测量） */
  function recordHuntSample(ip, result) {
    if (!ip || !result || result.loading || result.cancelled) return;
    var H = huntModule();
    if (!H || typeof H.sampleFromResult !== "function") return;
    var sample = H.sampleFromResult(ip, result, huntMeta());
    DS.huntSamples = H.appendSample(huntSamples(), sample, H.HUNT_SAMPLE_MAX);
    saveDS();
  }

  /* 「新一轮」：只换会话标记，历史样本不动——跨时段命中/抖动还靠这些样本 */
  function startNewHuntRound() {
    DS.huntSessionAt = Date.now();
    saveDS();
    renderHuntTable();
    routeStatus("已开始新一轮狩猎（" + fmtTime(new Date(DS.huntSessionAt)) + "）：历史测量保留，抖动与命中次数继续累计");
  }

  /* 「清空记录」：真正删掉本机保存的全部测量明细；先让用户确认 */
  function clearHuntRecords() {
    var n = huntSamples().length;
    if (!n) { toast("还没有测量记录可清"); return; }
    var ok = true;
    try { ok = window.confirm("清空本机保存的 " + n + " 条测量明细？抖动和命中次数会一起归零，已经导出的 CSV 不受影响。"); } catch (e) { /* 无 confirm 环境直接拒绝 */ ok = false; }
    if (!ok) return;
    DS.huntSamples = [];
    DS.huntSessionAt = 0;
    saveDS();
    renderHuntTable();
    log("狩猎记录已清空（原 " + n + " 条测量明细）", "warn");
  }

  /* 前端表格：按「测量明细」展示最近 200 条。抖动 = 同一 (IP, 线路, 时段) 最近 10 次
     成功样本的样本标准差；命中次数 = 同一 (IP, 线路) 跨时段累计，备注里带分时段分布。
     全量在 CSV / Markdown 导出里。 */
  function renderHuntTable() {
    var tbody = el("yxHuntTableBody");
    var sum = el("yxHuntSummary");
    if (!tbody) return;
    var H = huntModule();
    if (!H) { tbody.innerHTML = ""; return; }
    var rows = H.rowsFromSamples(huntSamples());
    var shown = rows.slice(-200);
    tbody.innerHTML = shown.map(function (r) {
      var hitCell = esc(String(r.hitCount));
      if (r.hitSummary && r.hitSummary.total && typeof H.hitSummaryText === "function") {
        var tip = H.hitSummaryText(r.hitSummary);
        if (tip) hitCell = '<span title="' + esc(tip) + '">' + hitCell + (r.crossSlotHit ? " ⇄" : "") + "</span>";
      }
      var cells = [
        esc(r.ip), esc(r.line), esc(r.period), esc(String(r.hops)), esc(r.exitHop),
        esc(r.premium), esc(r.confidence), esc(r.lastMs), esc(r.jitter),
        hitCell, esc(r.note), esc(H.bySlotCell ? H.bySlotCell(r) : "{}"),
      ];
      return '<tr' + (r.hit ? ' class="hit"' : '') + '>' + cells.map(function (c, i) {
        var cls = i === 11 ? ' class="note"' : (i >= 7 && i <= 10 ? ' class="num"' : '');
        return "<td" + cls + ">" + c + "</td>";
      }).join("") + "</tr>";
    }).join("");
    if (!shown.length) tbody.innerHTML = '<tr><td colspan="12" class="huntempty">还没有测量记录。验完路由后，每一次追踪都会进这张表。</td></tr>';
    if (sum) {
      var s = H.summarizeRows(rows);
      var ips = {};
      var cross = {};
      rows.forEach(function (r) {
        ips[r.ip] = true;
        if (r.crossSlotHit) cross[r.ip + "\u0000" + r.line] = true;
      });
      sum.textContent = rows.length
        ? ("共 " + rows.length + " 条测量（" + Object.keys(ips).length + " 个 IP）· rule C 命中 " + s.hit
          + " 次（high " + s.high + "）· 追踪失败 " + s.failed + " 次"
          + (Object.keys(cross).length ? " · 跨时段命中 IP " + Object.keys(cross).length + " 个" : "")
          + " · 抖动 = 同一 (IP, 线路, 时段) 最近 " + (H.HUNT_JITTER_WINDOW || 10) + " 次成功样本的样本标准差（<2 次为 —）；命中次数跨时段累计，备注里带分时段分布；表格显示最近 200 条，导出含全部")
        : "还没有测量记录。验完路由后，每一次追踪都会进这张表。";
    }
  }

  function huntRows() {
    var H = huntModule();
    if (!H) return [];
    var entries = [];
    routeOrder.forEach(function (ip) {
      var r = routeResults[ip];
      if (!r || r.loading) return;
      entries.push({ ip: ip, result: r });
    });
    return H.buildRecordRows(entries, huntMeta(), { samples: huntSamples() });
  }

  /* 导出用全量：本机保存的所有测量明细（含历史轮次），不是只看当前面板 */
  function huntExportRows() {
    var H = huntModule();
    if (!H) return [];
    var rows = H.rowsFromSamples(huntSamples());
    if (!rows.length) rows = huntRows();
    return rows;
  }

  function huntFileName(meta) {
    var H = huntModule();
    if (!H) return "youxuan-hunt.csv";
    return H.recordFileName(meta);
  }

  function exportHuntCsv() {
    var H = huntModule();
    if (!H) { toast("当前包缺狩猎辅助模块（tracehunt.js）"); return; }
    var rows = huntExportRows();
    if (!rows.length) { toast("还没有路由结果，先验几个 IP"); return; }
    var meta = huntMeta();
    var name = huntFileName(meta);
    downloadTextFile(name, H.rowsToCsv(rows)).then(function (via) {
      var s = H.summarizeRows(rows);
      toast("已导出 " + rows.length + " 行（含历史测量）" + (via === "data" ? "（新窗口打开后另存）" : "") + "：命中 " + s.hit + " 次");
      log("狩猎记录表 CSV：" + name + "（" + rows.length + " 行，命中 " + s.hit + " 次）", "ok");
    });
  }

  function exportHuntMarkdown() {
    var H = huntModule();
    if (!H) { toast("当前包缺狩猎辅助模块（tracehunt.js）"); return; }
    var rows = huntExportRows();
    if (!rows.length) { toast("还没有路由结果，先验几个 IP"); return; }
    var meta = huntMeta();
    var s = H.summarizeRows(rows);
    var cross = {};
    rows.forEach(function (r) { if (r.crossSlotHit) cross[r.ip + " · " + r.line] = true; });
    var crossKeys = Object.keys(cross);
    var head = "### 三网精品狩猎记录（" + meta.line + " · " + meta.period + "）\n\n"
      + "共 " + s.total + " 条测量，rule C 命中 " + s.hit + " 次（high " + s.high + "），追踪失败 " + s.failed + " 次。"
      + "抖动 = 同一 (IP, 线路, 时段) 最近 10 次成功终点延迟的样本标准差（分母 n−1，<2 次显示 —，跨时段不混算）；"
      + "命中次数 = 同一 (IP, 线路) 跨时段累计，备注里的「分时段：…」就是 by_slot。"
      + (crossKeys.length
        ? "\n\n跨时段命中（≥2 个时段各有命中且命中 ≥2 次）：" + crossKeys.slice(0, 20).join("；")
          + (crossKeys.length > 20 ? " 等 " + crossKeys.length + " 个" : "") + "。"
        : "")
      + "\n\n";
    copyText(head + H.rowsToMarkdown(rows)).then(function (ok) {
      if (ok) {
        toast("记录表 Markdown 已复制（" + rows.length + " 行）");
        log("狩猎记录表 Markdown 已复制：" + rows.length + " 行", "ok");
      } else {
        toast("复制失败（浏览器不让写剪贴板），改用「导出记录表 CSV」");
      }
    });
  }

  /* 池里已有的 172.64.229.* 追加为优先样本；meishero 的 12 个 NRT 已由
     tracehunt.js 的 P0_PRIORITY_NRT 内置优先纳入，池空也不影响。 */
  function huntPriorityIps() {
    var H = huntModule();
    var out = [];
    if (!H || typeof pool === "undefined" || !pool) return out;
    try {
      pool.forEach(function (v) {
        if (v && H.P0_PREFIX && String(v.ip).indexOf(H.P0_PREFIX) === 0) out.push(v.ip);
      });
    } catch (e) { /* pool 不可用时忽略 */ }
    return out;
  }

  function importP0Preset() {
    var H = huntModule();
    if (!H) { toast("当前包缺狩猎辅助模块（tracehunt.js）"); return; }
    var preset = H.p0Preset({ priority: huntPriorityIps() });
    var entries = preset.ips.map(function (ip) {
      return { ip: ip, region: null, port: null, carrier: null };
    });
    var res = addToPool(entries, "hunt-p0");
    try { renderPoolText(); } catch (e) { /* ignore */ }
    try { renderSources(); } catch (e) { /* ignore */ }
    try { renderRegions(); } catch (e) { /* ignore */ }
    log("P0 狩猎测试集：" + preset.ips.length + " 个（新增 " + res.added + "，已在池 " + res.dup + "）", "ok");
    if (routeRunning) {
      /* 正在跑别的就只导入，不去抢那一轮（否则 traceList 会直接返回） */
      toast("已导入 P0 46 条（候选池现在 " + pool.size + " 个）；等当前这轮验完再点一次就会直接开验");
      routeStatus("P0 46 条已进候选池。当前有一轮在跑，跑完后再点一次「导入并验 P0 46 条」。");
      return;
    }
    /* 直接验这 46 条：路由追踪不依赖先跑优选，一条命令就是一次去程，没有候选池延迟数据也能跑。
       这样第 1 轮不会因为池里还有别的 IP 而被「Top N」抽走，记录表也正好是这 46 行。 */
    toast("已导入 P0 46 条（新增 " + res.added + " 个），正在开验这 46 条…");
    traceList(preset.ips).then(function () {
      var s = huntModule() ? huntModule().summarizeRows(huntRows()) : null;
      if (s) log("P0 46 条验完：" + s.total + " 条，命中 " + s.hit + "（high " + s.high + "），失败 " + s.failed, "ok");
    });
  }

  function initRouteSection() {
    var bar = el("yxRouteBar");
    if (!window.__yxRouteReady) {
      /* 网页版 / 安卓：没有原生桥接，整块不显示，结果行也没有路由按钮 */
      if (bar) bar.style.display = "none";
      return;
    }
    if (bar) bar.style.display = "";
    var topBtn = el("yxRouteTopBtn");
    if (topBtn) topBtn.addEventListener("click", traceTop);
    var stopBtn = el("yxRouteStopBtn");
    if (stopBtn) {
      stopBtn.addEventListener("click", function () {
        if (!routeRunning) return;
        routeCancel = true;
        stopBtn.disabled = true;
        routeStatus("正在停止：不再开新的 trace，在飞的跑完…");
      });
    }
    var nEl = el("yxRouteTopN");
    if (nEl) {
      nEl.value = String(ROUTE_TOP_DEFAULT);
      nEl.addEventListener("change", function () {
        var v = huntModule() ? huntModule().normalizeTopN(nEl.value) : ROUTE_TOP_DEFAULT;
        nEl.value = String(v);
        if (topBtn) topBtn.textContent = "验 Top " + v + " 去程路由";
      });
    }
    var cEl = el("yxRouteConc");
    if (cEl) {
      cEl.value = String(DS.routeConcurrency || ROUTE_CONC_DEFAULT);
      cEl.addEventListener("change", function () {
        var v = huntModule() ? huntModule().normalizeConcurrency(cEl.value, 5) : ROUTE_CONC_DEFAULT;
        cEl.value = String(v);
        DS.routeConcurrency = v;
        saveDS();
      });
    }
    ["yxHuntLine", "yxHuntPeriod"].forEach(function (id) {
      var e = el(id);
      if (!e) return;
      e.addEventListener("change", function () {
        if (id === "yxHuntLine") DS.huntLine = e.value; else DS.huntPeriod = e.value;
        saveDS();
        /* 记录表用的就是这两个值，改完把统计句刷新一下 */
        routeStatus("记录表口径：" + huntMeta().line + " · " + huntMeta().period + "（导出时写进「线路」「时段」两列）");
      });
    });
    var presetBtn = el("yxHuntPresetBtn");
    if (presetBtn) presetBtn.addEventListener("click", importP0Preset);
    var csvBtn = el("yxHuntCsvBtn");
    if (csvBtn) csvBtn.addEventListener("click", exportHuntCsv);
    var mdBtn = el("yxHuntMdBtn");
    if (mdBtn) mdBtn.addEventListener("click", exportHuntMarkdown);
    var newBtn = el("yxHuntNewBtn");
    if (newBtn) newBtn.addEventListener("click", startNewHuntRound);
    var clearBtn = el("yxHuntClearBtn");
    if (clearBtn) clearBtn.addEventListener("click", clearHuntRecords);
    renderHuntTable();
    /* 1.3.18：桌面专属的 SNI 探测与离线归属面板（没有桥接时各自隐藏） */
    initSniSection();
    initAttribSection();
    routeStatus("装了 nexttrace 会用它（带每跳 ASN），没有就用系统 tracert/traceroute。并发默认 4 路（1–5 可调）。");
    /* 结果行里的「验路由」按钮按 window.__yxRouteReady 渲染；本文件比主脚本晚执行，
       所以这里补渲染一次排名，保证首屏就有按钮 */
    try { renderRanking(); } catch (e) { /* ignore */ }
  }

  /* ================= 1.3.18：自定义 SNI/Host/path 探测 + 离线归属（桌面专属） =================
     两件事都只在这里启用：安卓/网页没有对应桥接时整段不跑（HTML 也在同步脚本里删掉）。
     口径钉死：SNI 探测与 CF-Ray 404 只是附加证据，任何路径都不得单独产出「真 CF」标签；
     真 CF 只认官方 ips-v4 段内或 AS209242（+ WS 探针）。 */

  var SNI_READY = typeof NATIVE.sniProbe === "function";
  var ATTRIB_READY = typeof NATIVE.attribStatus === "function";

  function sniStatus(text) {
    var e = el("yxSniStatus");
    if (e) e.textContent = text || "";
  }

  function sniResultHtml(ip, res) {
    if (!res) return "";
    var okColor = res.cfRay ? "var(--good)" : "var(--warn)";
    var rows = [];
    rows.push('<div><b>' + esc(ip) + '</b> <span style="color:' + okColor + ';font-weight:600">' + esc(res.code || "—") + '</span>'
      + ' <span class="routehint">' + esc((res.ms != null ? res.ms + "ms · " : "") + "HTTP " + (res.status == null ? "—" : res.status)) + '</span></div>');
    rows.push('<div class="routehint">Host/SNI ' + esc(res.host || "") + ' · path ' + esc(res.path || "") + '</div>');
    rows.push('<div class="routehint">CF-Ray：' + esc(res.cfRay || "无") + (res.server ? (' · Server：' + esc(res.server)) : "") + '</div>');
    rows.push('<div class="routehint" style="color:var(--dim)">' + esc(res.note || "") + '</div>');
    return '<div class="routecard" style="margin-top:8px">' + rows.join("") + '</div>';
  }

  function runSniProbe() {
    if (!SNI_READY) { toast("当前端不支持自定义 SNI 探测"); return; }
    var list = keptResults();
    var ip = (val("yxSniIp") || "").trim() || (list[0] && list[0].ip) || "";
    if (!ip) { toast("先跑一次优选，或在 IP 框里填一个 IP"); return; }
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) { toast("IP 格式不对（只支持 IPv4 字面量）"); return; }
    var host = (val("yxSniHost") || "").trim();
    var p = (val("yxSniPath") || "").trim();
    var btn = el("yxSniBtn");
    if (btn) btn.disabled = true;
    sniStatus("正在探测 " + ip + " …");
    NATIVE.sniProbe(ip, { host: host, path: p, timeoutMs: 6000 }).then(function (res) {
      var out = el("yxSniOut");
      if (out) out.innerHTML = sniResultHtml(ip, res);
      sniStatus(res && res.cfRay ? "有 CF-Ray（附加证据，不是真 CF 判定）" : "完成：没有拿到 CF-Ray 证据");
    }).catch(function () {
      sniStatus("探测失败：网络错误");
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function attribStatusLine(st) {
    if (!st || st.error) return "离线归属：状态读取失败";
    var isp = st.ispip || {};
    var bgp = st.bgp || {};
    function age(ms) {
      if (ms == null) return "未建缓存";
      var h = Math.round(ms / 3600000);
      return h < 1 ? (Math.max(1, Math.round(ms / 60000)) + " 分钟前") : (h + " 小时前");
    }
    return "ispip 表 " + age(isp.ageMs) + (isp.stale ? "（已过期，等刷新）" : "") +
      " · BGP 起源表 " + age(bgp.ageMs) + (bgp.stale ? "（已过期，等刷新）" : "") +
      " · 规则 24h 刷新 / 7 天回退";
  }

  function renderAttribStatus(st) {
    var line = el("yxAttribStatus");
    if (line) line.textContent = attribStatusLine(st);
    var detail = el("yxAttribDetail");
    if (!detail) return;
    if (!st || st.error) { detail.innerHTML = ""; return; }
    var isp = st.ispip || {};
    var bgp = st.bgp || {};
    var ispSrc = (isp.sources || []).map(function (s) {
      return esc(s.file) + (s.ok ? " ok" : (" 失败：" + esc(s.error || ""))) + (s.stale ? "（回退）" : "");
    }).join(" · ");
    var bgpSrc = (bgp.sources || []).map(function (s) {
      return "AS" + s.asn + (s.ok ? (" " + (s.count || 0) + " 段") : (" 失败：" + esc(s.error || ""))) + (s.stale ? "（回退）" : "");
    }).join(" · ");
    detail.innerHTML = '<div class="routehint">ispip 文件：' + (ispSrc || "—") + '</div>'
      + '<div class="routehint">BGP 前缀：' + (bgpSrc || "—") + '</div>';
  }

  function loadAttribStatus() {
    if (!ATTRIB_READY) return Promise.resolve(null);
    return NATIVE.attribStatus().then(function (st) {
      renderAttribStatus(st);
      return st;
    }).catch(function () { return null; });
  }

  function refreshAttrib() {
    if (!ATTRIB_READY) { toast("当前端不支持离线归属"); return; }
    var btn = el("yxAttribRefreshBtn");
    if (btn) btn.disabled = true;
    var line = el("yxAttribStatus");
    if (line) line.textContent = "正在拉取 ispip 与 BGP 前缀表（首次约几秒）…";
    NATIVE.attribRefresh().then(function (res) {
      renderAttribStatus(res && res.status ? res.status : null);
      log("离线归属刷新：" + (res && res.ok ? "完成" : "部分失败（沿用缓存，标 stale）"), res && res.ok ? "ok" : "warn");
    }).catch(function () {
      if (line) line.textContent = "刷新失败：网络错误（继续用缓存）";
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function selfCheckAttrib() {
    if (!ATTRIB_READY) { toast("当前端不支持离线归属"); return; }
    var out = el("yxAttribSelf");
    if (out) out.textContent = "正在识别本机当前出口…";
    NATIVE.attribSelfCheck().then(function (r) {
      if (!out) return;
      if (!r || !r.ok) {
        out.textContent = "自检未完成：" + esc((r && r.error) || "未知") + "（不影响国内跳归属证据）";
        return;
      }
      out.innerHTML = '当前出口 ' + esc(r.egressIp) + ' → <b>' + esc(r.label || "未在 ispip 表内") + '</b>'
        + '<span class="routehint">（ispip 表 ' + esc(r.tableState || "") + (r.stale ? " · 回退" : "") + '；这只是「本机现在走哪家」，不覆盖 traceroute 的国内跳归属）</span>';
    }).catch(function () {
      if (out) out.textContent = "自检失败：网络错误";
    });
  }

  function prescreenAttrib() {
    if (!ATTRIB_READY) { toast("当前端不支持离线归属"); return; }
    var list = keptResults();
    var n = Math.min(100, Math.max(1, list.length));
    var ips = list.slice(0, n).map(function (r) { return r.ip; });
    if (!ips.length) { toast("还没有保留名单，先跑一次优选"); return; }
    var out = el("yxAttribPrescreen");
    if (out) out.textContent = "正在对保留名单前 " + ips.length + " 个做起源 ASN 预筛…";
    NATIVE.attribPrescreen(ips).then(function (res) {
      if (!res || !res.ok) { if (out) out.textContent = "预筛失败"; return; }
      var map = window.__yxOriginAsn || (window.__yxOriginAsn = {});
      (res.results || []).forEach(function (x) { if (x && x.ip) map[x.ip] = x.origin || null; });
      var s = res.summary || {};
      if (out) {
        out.innerHTML = '预筛完成：' + (s.total || 0) + ' 个，起源 ASN 命中精品（CN2/CUII/CMIN2/CUG）' + (s.premiumOrigin || 0)
          + ' 个，ispip 认得国内运营商 ' + (s.domesticCarrier || 0) + ' 个，两层都未判定 ' + (s.unknown || 0) + ' 个。'
          + '<span class="routehint">' + esc(res.note || "") + '</span>';
      }
      log("起源 ASN 预筛完成：" + (s.premiumOrigin || 0) + "/" + (s.total || 0) + " 命中精品 ASN（不是路径）", "info");
      try { renderRanking(); } catch (e) { /* ignore */ }
    }).catch(function () {
      if (out) out.textContent = "预筛失败：网络错误";
    });
  }

  function initAttribSection() {
    if (!el("yxAttribPanel")) return;
    if (!ATTRIB_READY) { el("yxAttribPanel").style.display = "none"; return; }
    el("yxAttribPanel").style.display = "";
    loadAttribStatus();
    var rb = el("yxAttribRefreshBtn");
    if (rb) rb.addEventListener("click", refreshAttrib);
    var sb = el("yxAttribSelfBtn");
    if (sb) sb.addEventListener("click", selfCheckAttrib);
    var pb = el("yxAttribPreBtn");
    if (pb) pb.addEventListener("click", prescreenAttrib);
  }

  function initSniSection() {
    if (!el("yxSniPanel")) return;
    if (!SNI_READY) { el("yxSniPanel").style.display = "none"; return; }
    el("yxSniPanel").style.display = "";
    var b = el("yxSniBtn");
    if (b) b.addEventListener("click", runSniProbe);
  }

  var lastPlan = null;

  /* B5：按 lastPlan 是否有写入恢复「立即推送」按钮——有写入才启用，没有计划/全是不变就禁用 */
  function syncPushBtn() {
    var b = el("yxDnsPush");
    if (!b) return;
    var writes = (lastPlan || []).filter(function (p) { return p.action !== "noop"; }).length;
    b.disabled = writes === 0;
  }

  function bindDesktopTab() {
    var on = function (id, ev, fn) { var e = el(id); if (e) e.addEventListener(ev, fn); };

    on("yxPauseBtn", "click", function () {
      window.__yxPaused = !window.__yxPaused;
      el("yxPauseBtn").textContent = window.__yxPaused ? "继续" : "暂停";
      log(window.__yxPaused ? "已暂停：当前探针跑完后不再取新 IP" : "已继续", "warn");
    });

    /* 1.3.4 代理识别：确认当前出口 IP / 标记为代理出口 / 基线列表删除（事件委托，列表重建后仍有效） */
    on("yxProxyConfirmBtn", "click", function () {
      if (!lastProxyState || !lastProxyState.egressIp) { toast("还没测到出口 IP"); return; }
      var label = proxyBaselineAdd(lastProxyState.egressIp, val("yxProxyLabel"), lastProxyState.asn, lastProxyState.org);
      log("已把出口 " + lastProxyState.egressIp + (label ? "（" + label + "）" : "") + " 记入直连名单", "ok");
      renderProxySection(true);
      refreshProxyStatus({ reload: false });
    });

    on("yxProxyMarkProxyBtn", "click", function () {
      if (!lastProxyState || !lastProxyState.egressIp) { toast("还没测到出口 IP"); return; }
      var ip = lastProxyState.egressIp;
      proxyKnownAdd(ip, lastProxyState.asn, lastProxyState.org);
      normalizeProxyBaseline();
      DS.proxyBaseline.ips = DS.proxyBaseline.ips.filter(function (e) { return e && e.ip !== ip; });
      saveDS();
      log("已把出口 " + ip + " 记为代理出口，下次出现直接判代理在线", "ok");
      renderProxySection(true);
      refreshProxyStatus({ reload: false });
    });

    on("yxProxyBaselineList", "click", function (ev) {
      var t = ev && ev.target;
      if (!t || !t.getAttribute) return;
      var delIp = t.getAttribute("data-yx-del-ip");
      var delKnown = t.getAttribute("data-yx-del-known");
      if (!delIp && !delKnown) return;
      normalizeProxyBaseline();
      if (delIp) {
        DS.proxyBaseline.ips = DS.proxyBaseline.ips.filter(function (e) { return e && e.ip !== delIp; });
        log("已从直连名单删除 " + delIp, "warn");
      } else {
        DS.proxyBaseline.knownProxyIps = DS.proxyBaseline.knownProxyIps.filter(function (e) { return e && e.ip !== delKnown; });
        log("已从代理出口名单删除 " + delKnown, "warn");
      }
      saveDS();
      renderProxySection(true);
      refreshProxyStatus({ reload: false });
    });

    on("yxTopNCopyBtn", "click", function () {
      var n = Math.min(100, Math.max(1, +val("yxTopN") || 10));
      var list = keptResults().slice(0, n);
      if (!list.length) { toast("没有可复制的结果，先跑一次优选"); return; }
      copyText(list.map(function (r) { return r.ip; }).join("\n")).then(function (ok) {
        toast(ok ? ("已复制前 " + list.length + " 个 IP") : "复制失败");
      });
    });

    ["yxLossCap", "yxMinDl", "yxBlockRegions", "yxAllowRegions", "yxWJit", "yxWLoss", "yxWDlCap", "yxPortFilter", "yxDlStageEnabled", "yxDlStageTopN", "yxDlStageBytes", "yxDlStageShards",
     "yxWsSni", "yxWsPath",
     "yxScheduleEnabled", "yxScheduleHours", "yxScheduleAutoPush", "yxDnsProvider", "yxCfToken", "yxCfZoneId",
     "yxDnsRecordName", "yxDnsSplit", "yxDnsCtName", "yxDnsCmName", "yxDnsCuName", "yxDnsProxied",
     "yxDnspodToken", "yxDnspodDomain", "yxAliyunKey", "yxAliyunSecret", "yxAliyunDomain",
     "yxTgEnabled", "yxTgToken", "yxTgChatId", "yxTgApiBase",
     "yxWebdavEnabled", "yxWebdavUrl", "yxWebdavUser", "yxWebdavPass", "yxWebdavRemotePath", "yxWebdavAuto", "yxWebdavIntervalHours",
     "yxUpdateManifestUrl", "yxUpdateMirror", "yxAutoUpdateCheck"].forEach(function (id) {
      on(id, "change", function () { readDesktopInputs(); syncDesktopInputs(); renderRanking(); renderExport(); });
      on(id, "input", function () { readDesktopInputs(); });
    });

    on("yxWebdavBtn", "click", function () {
      readDesktopInputs();
      saveDS();
      runWebdavBackup(true);
    });

    on("yxUpdateCheckBtn", "click", function () {
      readDesktopInputs();
      runUpdateCheck(true);
    });

    on("yxUpdateDownloadBtn", "click", function () {
      downloadPendingUpdate();
    });

    on("yxDnsRead", "click", function () {
      readDesktopInputs();
      var plan = el("yxDnsPlan");
      if (plan) plan.innerHTML = '<p class="desc">正在读取…</p>';
      NATIVE.dnsListRecords(dnsCfg()).then(function (res) {
        if (!res || !res.ok) {
          if (plan) plan.innerHTML = '<p class="desc" style="color:var(--bad)">读取失败：' + esc(res && res.error ? res.error : "未知") + "。检查 Token / Zone ID / 域名是否填对。</p>";
          return;
        }
        var rows = (res.records || []).map(function (r) {
          return "<tr><td>" + esc(r.type) + "</td><td>" + esc(r.name) + "</td><td>" + esc(r.content) + "</td></tr>";
        }).join("");
        if (plan) plan.innerHTML = '<p class="desc">现有记录（' + (res.records || []).length + " 条）：</p>"
          + '<table style="width:100%;font-size:13px"><tr><th>类型</th><th>记录名</th><th>内容</th></tr>' + rows + "</table>";
        log("DNS 记录已读取：" + (res.records || []).length + " 条", "ok");
      }).catch(function () {
        if (plan) plan.innerHTML = '<p class="desc" style="color:var(--bad)">读取失败：网络错误</p>';
      });
    });

    on("yxDnsPreview", "click", function () {
      readDesktopInputs();
      var top = keptResults();
      if (!top.length) { toast("没有可推送的结果，先跑一次优选"); return; }
      /* B3：按地址族选记录类型——IPv4 最快的一个推 A，IPv6 最快的一个推 AAAA；
         分流模式下三条记录名各推一套 */
      var topIps = top.map(function (r) { return r.ip; });
      var targets = [];
      if (typeof dnsTargetsFor === "function") {
        if (DS.dnsSplit) {
          [DS.dnsCtName, DS.dnsCmName, DS.dnsCuName].forEach(function (nm) {
            targets = targets.concat(dnsTargetsFor(topIps, nm, !!DS.dnsProxied));
          });
        } else {
          targets = dnsTargetsFor(topIps, DS.dnsRecordName, !!DS.dnsProxied);
        }
      } else {
        var topIp = top[0].ip;
        if (DS.dnsSplit) {
          targets = [
            { name: DS.dnsCtName, type: "A", content: topIp, ttl: 60, proxied: !!DS.dnsProxied },
            { name: DS.dnsCmName, type: "A", content: topIp, ttl: 60, proxied: !!DS.dnsProxied },
            { name: DS.dnsCuName, type: "A", content: topIp, ttl: 60, proxied: !!DS.dnsProxied }
          ];
        } else {
          targets = [{ name: DS.dnsRecordName, type: "A", content: topIp, ttl: 60, proxied: !!DS.dnsProxied }];
        }
      }
      var plan = el("yxDnsPlan");
      if (plan) plan.innerHTML = '<p class="desc">正在预览…</p>';
      el("yxDnsPush").disabled = true;
      NATIVE.dnsPreview(dnsCfg(), targets).then(function (res) {
        if (!res || !res.ok) {
          if (plan) plan.innerHTML = '<p class="desc" style="color:var(--bad)">预览失败：' + esc(res && res.error ? res.error : "未知") + "。检查 Token / Zone ID / 域名是否填对。</p>";
          syncPushBtn(); /* B5：预览失败后按 lastPlan 是否有写入恢复按钮，不再永久 disabled */
          return;
        }
        lastPlan = res.plan || [];
        var rows = lastPlan.map(function (p) {
          var act = p.action === "create" ? "新增" : (p.action === "update" ? "更新" : "不变");
          var old = p.existing ? esc(p.existing.content) : "—";
          return "<tr><td>" + act + "</td><td>" + esc(p.target.type) + "</td><td>" + esc(p.target.name) + "</td><td>" + old + "</td><td>" + esc(p.target.content) + "</td></tr>";
        }).join("");
        var writes = lastPlan.filter(function (p) { return p.action !== "noop"; }).length;
        /* B6：同名同类型有多条记录时警告——推送只改第一条，重复的要去 DNS 面板手动删 */
        var dupN = lastPlan.filter(function (p) { return p.duplicates && p.duplicates.length; }).length;
        if (plan) plan.innerHTML = '<p class="desc">预览变更（共 ' + lastPlan.length + " 条，" + writes + ' 条要改；没点「立即推送」之前什么都不会改）：</p>'
          + (dupN ? '<p class="desc" style="color:var(--bad)">注意：有 ' + dupN + " 条目标在 DNS 里有重复记录（同名同类型多条），推送只改其中的第一条，重复的请去 DNS 面板手动删除，否则旧 IP 还会分流。</p>" : "")
          + '<table style="width:100%;font-size:13px"><tr><th>动作</th><th>类型</th><th>记录名</th><th>现在</th><th>改成</th></tr>' + rows + "</table>";
        syncPushBtn();
        if (writes === 0) log("DNS 预览：记录已是最新，不用改", "ok");
      }).catch(function () {
        if (plan) plan.innerHTML = '<p class="desc" style="color:var(--bad)">预览失败：网络错误</p>';
        syncPushBtn(); /* B5：同上 */
      });
    });

    on("yxDnsPush", "click", function () {
      if (!lastPlan || !lastPlan.length) { toast("先点「预览变更」"); return; }
      readDesktopInputs();
      el("yxDnsPush").disabled = true;
      NATIVE.dnsPush(dnsCfg(), lastPlan).then(function (res) {
        if (res && res.ok) {
          DS.dnsPushConfirmed = true;
          saveDS();
          log("DNS 推送完成", "ok");
          toast("DNS 推送完成");
          var plan = el("yxDnsPlan");
          if (plan) plan.innerHTML = '<p class="desc" style="color:var(--good)">已推送。定时自动推送已解锁（分流模式除外）。</p>';
        } else if (res && res.half) {
          /* 1.3.16：有写入也有失败 → 🟡 半成功。定时自动推送仍不解锁，避免拿残缺记录去自动跑 */
          var c2 = dnsApplyCounts(res);
          log("DNS 推送半成功（🟡）：成功 " + c2.ok + " 条，失败 " + c2.bad + " 条（" + (res.error || "未知") + "）；没成功的请检查后在 DNS 面板手动补", "warn");
          toast("🟡 DNS 半成功：成功 " + c2.ok + " 条、失败 " + c2.bad + " 条");
          var plan2 = el("yxDnsPlan");
          if (plan2) plan2.innerHTML = '<p class="desc" style="color:#f5b84c">🟡 半成功：成功 ' + c2.ok + " 条，失败 " + c2.bad + " 条。定时自动推送仍未解锁，请先在某次完整成功后再说。</p>";
          el("yxDnsPush").disabled = false;
        } else {
          log("DNS 推送失败：" + (res && res.error ? res.error : "未知"), "err");
          toast("DNS 推送失败");
          el("yxDnsPush").disabled = false;
        }
      }).catch(function () {
        toast("DNS 推送失败：网络错误");
        el("yxDnsPush").disabled = false;
      });
    });

    on("yxTgTest", "click", function () {
      readDesktopInputs();
      if (!DS.telegramBotToken || !DS.telegramChatId) { toast("先填 Bot Token 和 Chat ID"); return; }
      NATIVE.notifyTelegram({
        telegramBotToken: DS.telegramBotToken,
        telegramChatId: DS.telegramChatId,
        telegramApiBaseUrl: DS.telegramApiBaseUrl
      }, "在线优选桌面版通知测试").then(function (res) {
        toast(res && res.ok ? "测试通知已发送" : ("发送失败：" + (res && res.error ? res.error : "未知")));
      }).catch(function () { toast("发送失败：网络错误"); });
    });

    on("yxCfgExport", "click", function () {
      readDesktopInputs();
      var cfg = { app: "youxuan-desktop", version: 1, exportedAt: new Date().toISOString(), web: collectState(), desktop: DS };
      var text = JSON.stringify(cfg, null, 2);
      var done = function (ok) { toast(ok ? "配置已导出" : "导出失败"); };
      if (NATIVE.saveTextFile) {
        NATIVE.saveTextFile("youxuan-config.json", text).then(function (res) { done(res && res.ok); }).catch(function () { done(false); });
      } else {
        downloadTextFile("youxuan-config.json", text).then(function () { done(true); }).catch(function () { done(false); });
      }
    });

    on("yxCfgImport", "click", function () {
      var apply = function (text) {
        var cfg = null;
        try { cfg = JSON.parse(text); } catch (e) { toast("配置文件解析失败"); return; }
        if (!cfg || typeof cfg !== "object" || (cfg.app !== "youxuan-desktop" && !cfg.web)) { toast("这不是在线优选的配置文件"); return; }
        if (cfg.desktop && typeof cfg.desktop === "object") {
          Object.keys(DS_DEFAULTS).forEach(function (k) {
            if (cfg.desktop[k] !== undefined) DS[k] = cfg.desktop[k];
          });
          try { NATIVE.setDesktopSettings(DS); } catch (e) { /* ignore */ }
        }
        if (cfg.web && typeof cfg.web === "object") {
          try { localStorage.setItem(LS_KEY, JSON.stringify(cfg.web)); } catch (e) { /* ignore */ }
        }
        toast("配置已导入，正在刷新…");
        setTimeout(function () { location.reload(); }, 600);
      };
      if (NATIVE.readTextFile) {
        NATIVE.readTextFile().then(function (res) {
          if (res && res.ok) apply(res.text);
          else if (res && !res.cancelled) toast("读取失败");
        }).catch(function () { toast("读取失败"); });
      } else {
        var input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.onchange = function () {
          var f = input.files && input.files[0];
          if (!f) return;
          var rd = new FileReader();
          rd.onload = function () { apply(String(rd.result || "")); };
          rd.readAsText(f);
        };
        input.click();
      }
    });
  }

  /* ================= 启动 ================= */
  buildDesktopTab();

  /* 文案改成桌面版口径 */
  try {
    var kicker = document.querySelector(".kicker span:last-child");
    if (kicker) kicker.textContent = "Cloudflare 多地区 IP 优选 · 桌面原生实测（真实 TCP 延迟）";
    var foot = document.querySelector(".sidefoot p");
    if (foot) foot.textContent = "测速在本机原生运行：真实 TCP 建连延迟、逐 IP 下载与丢包。";
  } catch (e) { /* ignore */ }

  /* 历史只留 30 天内的（网页版是最近 8 次） */
  try {
    var cutoff = Date.now() - 30 * 864e5;
    var before = runs.length;
    runs = runs.filter(function (r) { return r.at && new Date(r.at).getTime() >= cutoff; });
    if (runs.length !== before) saveState();
  } catch (e) { /* ignore */ }

  /* 去程路由面板（只有原生桥接存在时才启用） */
  try { initRouteSection(); } catch (e) { /* ignore */ }

  /* 读回已保存的桌面版设置，再同步一次界面 */
  try {
    NATIVE.getDesktopSettings().then(function (s) {
      if (s && typeof s === "object") {
        Object.keys(DS_DEFAULTS).forEach(function (k) {
          if (s[k] !== undefined) DS[k] = s[k];
        });
        normalizeProxyBaseline();
        syncDesktopInputs();
        renderRanking();
        renderExport();
      }
      /* 1.3.4 启动时全量检测一次代理状态（forceReloadProxyConfig + resolveProxy
         + net.fetch trace），画左下角指示器与桌面版页“代理识别”区 */
      refreshProxyStatus({ reload: true });
      /* 启动时自动查一次更新：每天最多一次，只查不下载；失败也不打扰 */
      try {
        if (DS.autoUpdateCheck && Date.now() - (DS.lastUpdateCheckAt || 0) > 24 * 3600 * 1000) {
          runUpdateCheck(false);
        }
      } catch (e) { /* ignore */ }
    }).catch(function () { /* 用默认值 */ });
  } catch (e) { /* ignore */ }
})();
