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

  /* ================= 桌面版设置（存在主进程 userData / Android SharedPreferences） ================= */
  var DS_DEFAULTS = {
    lossCap: 15,            /* 丢包率上限 %，0 = 不过滤 */
    minDl: 0,               /* 最低下载 Mbps，0 = 不过滤 */
    blockRegions: "",       /* 屏蔽的地区码，逗号分隔，如 US,FR */
    dlStageEnabled: true,   /* 下载段（第四段）开关 */
    dlStageTopN: 10,
    dlStageBytes: 5242880,
    dlStageShards: 4,
    scheduleEnabled: false,
    scheduleHours: 6,
    scheduleAutoPush: false,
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
    autoUpdateCheck: true,   /* 每天最多自动查一次，只查不下载 */
    lastUpdateCheckAt: 0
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

  window.__yxNativeProbeOnce = function (ip, timeoutMs, signal) {
    if (signal && signal.aborted) return Promise.resolve(null);
    return NATIVE.probe(ip, timeoutMs).then(function (res) {
      if (signal && signal.aborted) return null;
      if (!res || !res.ok) return null;
      window.__yxNativeMeta[ip] = { tcp: res.tcpMs, tls: res.tlsMs, colo: res.colo, loc: res.loc };
      return (typeof res.ms === "number" && isFinite(res.ms)) ? res.ms : null;
    }).catch(function () { return null; });
  };

  /* ================= 保留过滤 ================= */
  window.__yxKeepFilter = function (r) {
    if (DS.lossCap > 0) {
      var lp = lossPct(r);
      if (lp != null && lp > DS.lossCap) return false;
    }
    if (DS.minDl > 0) {
      var v = dlValueOf(r);
      if (v == null || v < DS.minDl) return false;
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

  /* ================= 下载段（第四段） ================= */
  window.__yxDownloadStage = function (byIp) {
    if (!DS.dlStageEnabled) return Promise.resolve();
    var groups = computeGroups(results, selectedRegions, +$("keepPer").value, +$("latCap").value, "quality");
    var kept = [];
    groups.forEach(function (g) { kept = kept.concat(g.kept); });
    kept = sortAlive(kept, "quality").slice(0, Math.max(0, DS.dlStageTopN || 0));
    if (!kept.length) return Promise.resolve();
    log("下载段开始：对保留前 " + kept.length + " 个做逐 IP 下载测速（原生实测）…");
    var conc = 3, idx = 0, done = 0;
    function lane() {
      if (idx >= kept.length) return Promise.resolve();
      var r = kept[idx++];
      return NATIVE.download(r.ip, {
        bytes: DS.dlStageBytes || 5242880,
        shards: DS.dlStageShards || 4,
        timeoutMs: 15000
      }).then(function (res) {
        if (res && res.ok) {
          r.dl = res.mbps;
          var u = byIp.get(r.ip);
          if (u) u.dl = res.mbps;
        }
        done++;
        if (done % 5 === 0 || done === kept.length) renderRanking();
      }).catch(function () { /* 单个失败不中断整段 */ }).then(lane);
    }
    var lanes = [];
    for (var i = 0; i < Math.min(conc, kept.length); i++) lanes.push(lane());
    return Promise.all(lanes).then(function () {
      var okN = kept.filter(function (r) { return typeof r.dl === "number"; }).length;
      log("下载段完成：保留前 " + kept.length + " 个里 " + okN + " 个测到真实下载速度", okN > 0 ? "ok" : "warn");
    });
  };

  /* ================= 跑完钩子 ================= */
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
  };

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
    var targets = [{ name: DS.dnsRecordName, type: "A", content: top[0].ip, ttl: 60, proxied: !!DS.dnsProxied }];
    NATIVE.dnsPreview(dnsCfg(), targets).then(function (pv) {
      if (!pv || !pv.ok) { log("定时自动推送预览失败：" + (pv && pv.error ? pv.error : "未知"), "err"); return; }
      var writes = (pv.plan || []).filter(function (p) { return p.action !== "noop"; });
      if (!writes.length) { log("定时自动推送：DNS 记录已是最新，不用改", "ok"); return; }
      return NATIVE.dnsPush(dnsCfg(), pv.plan).then(function (res) {
        if (res && res.ok) log("定时自动推送完成：" + DS.dnsRecordName + " → " + top[0].ip, "ok");
        else log("定时自动推送失败：" + (res && res.error ? res.error : "未知"), "err");
      });
    }).catch(function () { /* ignore */ });
  }

  /* ================= 定时器 ================= */
  setInterval(function () {
    if (!DS.scheduleEnabled) return;
    if (runningNow()) return;
    if (!pool || pool.size === 0) return;
    var intervalMs = Math.max(1, DS.scheduleHours || 6) * 3600 * 1000;
    if (Date.now() - (DS.lastRunAt || 0) < intervalMs) return;
    log("定时任务到点，开始自动优选…");
    DS.lastRunAt = Date.now();
    saveDS();
    runTest();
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

      + '<section class="panel"><h2>应用更新</h2>'
      + '<p class="desc">检查新版本：默认每天最多自动查一次，只查不下载；发现新版后由你确认再下载。下载完会先校验 SHA256，对不上就丢弃、绝不安装。桌面版是 portable 单文件：新版会下载到当前 exe 旁边，关闭旧版后双击新文件启动（不是自动替换）。Android 版下载校验通过后会打开系统安装器，由你在系统界面确认安装，绝不静默安装。</p>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">更新清单地址</span><span class="b" style="display:block">默认 https://hym.hidns.vip/youxuan-desktop/updates.json；清单要先部署到这个地址才会生效</span></span><input type="text" id="yxUpdateManifestUrl" style="width:320px" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">每天自动检查一次</span><span class="b" style="display:block">只查不下载；关掉就只在你点「检查更新」时查</span></span><input type="checkbox" id="yxAutoUpdateCheck" /></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">'
      + '<button type="button" class="btn" id="yxUpdateCheckBtn">检查更新</button>'
      + '<button type="button" class="btn grad" id="yxUpdateDownloadBtn" disabled>下载更新</button>'
      + '</div>'
      + '<p class="desc" id="yxUpdateStatus" style="margin-top:8px">还没检查过更新</p>'
      + '</section>'

      + '<section class="panel"><h2>保留过滤（跑完后才生效）</h2>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">丢包率上限（%）</span><span class="b" style="display:block">超过这个丢包率的不保留，0 = 不过滤（默认 15）</span></span><input type="number" id="yxLossCap" min="0" max="100" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">最低下载速度（Mbps）</span><span class="b" style="display:block">没有逐 IP 下载数据的按不达标处理，0 = 不过滤</span></span><input type="number" id="yxMinDl" min="0" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">屏蔽地区</span><span class="b" style="display:block">逗号分隔的地区码，如 US,FR；未知地区不屏蔽</span></span><input type="text" id="yxBlockRegions" placeholder="US,FR" style="width:160px" /></div>'
      + '</section>'

      + '<section class="panel"><h2>下载段（第四段）</h2>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">精测后做逐 IP 下载测速</span><span class="b" style="display:block">关掉就是极速模式（只跑前三段）</span></span><input type="checkbox" id="yxDlStageEnabled" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">下载测速数量（保留前 N 个）</span><span class="b" style="display:block">只对保留名单里最快的前 N 个测下载</span></span><input type="number" id="yxDlStageTopN" min="0" max="100" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">每次下载字节数</span><span class="b" style="display:block">默认 5242880（5 MB）</span></span><input type="number" id="yxDlStageBytes" min="1048576" step="1048576" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">下载分片数</span><span class="b" style="display:block">Range 分片并行数，不支持 Range 时自动回退完整 GET</span></span><input type="number" id="yxDlStageShards" min="1" max="8" /></div>'
      + '</section>'

      + '<section class="panel"><h2>定时任务</h2>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">定时自动跑</span><span class="b" style="display:block">到点自动跑一次优选（应用开着才跑）</span></span><input type="checkbox" id="yxScheduleEnabled" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">间隔（小时）</span><span class="b" style="display:block">上次跑完后隔多久再跑</span></span><input type="number" id="yxScheduleHours" min="1" max="168" /></div>'
      + '<div class="setrow"><span class="lab"><span class="a" style="display:block">跑完自动推送 DNS</span><span class="b" style="display:block">只在手动预览并推送过一次之后才生效；分流模式不自动推</span></span><input type="checkbox" id="yxScheduleAutoPush" /></div>'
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

      + '<section class="panel"><h2>配置导入 / 导出</h2>'
      + '<p class="desc">导出一份 JSON，里面是网页版设置与桌面版设置；导入时会先校验，网页版部分写回后刷新页面生效。</p>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<button type="button" class="btn" id="yxCfgExport">导出配置</button>'
      + '<button type="button" class="btn" id="yxCfgImport">导入配置</button>'
      + '</div>'
      + '</section>'

      + '<section class="panel principle"><h2>桌面版测速说明</h2>'
      + '<p>桌面版的延迟是真实 TCP 建连耗时（不是浏览器 fetch 计时），丢包率是 TCP 尝试失败次数 / 总尝试次数，下载速度是逐 IP 原生实测（Range 分片拉 speed.cloudflare.com 的文件），落地节点（colo）是追踪探测 /cdn-cgi/trace 直接读到的。同一批 IP 在不同网络上结果不同，测的时候别开代理/VPN。历史保留 30 天、最多 100 次。</p></section>';
    bindDesktopTab();
    syncDesktopInputs();
  }

  function syncDesktopInputs() {
    var set = function (id, v) { var e = el(id); if (e) e.value = v; };
    var setC = function (id, v) { var e = el(id); if (e) e.checked = !!v; };
    set("yxLossCap", DS.lossCap);
    set("yxMinDl", DS.minDl);
    set("yxBlockRegions", DS.blockRegions);
    setC("yxDlStageEnabled", DS.dlStageEnabled);
    set("yxDlStageTopN", DS.dlStageTopN);
    set("yxDlStageBytes", DS.dlStageBytes);
    set("yxDlStageShards", DS.dlStageShards);
    setC("yxScheduleEnabled", DS.scheduleEnabled);
    set("yxScheduleHours", DS.scheduleHours);
    setC("yxScheduleAutoPush", DS.scheduleAutoPush);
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
    setC("yxAutoUpdateCheck", DS.autoUpdateCheck);
    var split = el("yxSplitRows");
    if (split) split.classList.toggle("hidden", !DS.dnsSplit);
    var st = el("yxScheduleState");
    if (st) {
      st.textContent = DS.scheduleEnabled
        ? ("已开启，每 " + (DS.scheduleHours || 6) + " 小时跑一次；上次跑完：" + (DS.lastRunAt ? fmtTime(new Date(DS.lastRunAt)) : "还没跑过"))
        : "未开启";
    }
    var ns = el("yxNativeStatus");
    if (ns) {
      ns.textContent = "原生桥接：" + (PLATFORM === "android" ? "Android（Capacitor 原生插件）" : "Electron（主进程）")
        + " · 真实 TCP 探测已启用 · 设置存在本机，不会上传";
    }
  }

  function readDesktopInputs() {
    var num = function (id, def) { var v = +val(id); return isNaN(v) ? def : v; };
    DS.lossCap = Math.min(100, Math.max(0, num("yxLossCap", 15)));
    DS.minDl = Math.max(0, num("yxMinDl", 0));
    DS.blockRegions = val("yxBlockRegions").trim();
    DS.dlStageEnabled = checked("yxDlStageEnabled");
    DS.dlStageTopN = Math.min(100, Math.max(0, num("yxDlStageTopN", 10)));
    DS.dlStageBytes = Math.max(1048576, num("yxDlStageBytes", 5242880));
    DS.dlStageShards = Math.min(8, Math.max(1, num("yxDlStageShards", 4)));
    DS.scheduleEnabled = checked("yxScheduleEnabled");
    DS.scheduleHours = Math.min(168, Math.max(1, num("yxScheduleHours", 6)));
    DS.scheduleAutoPush = checked("yxScheduleAutoPush");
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
    DS.autoUpdateCheck = checked("yxAutoUpdateCheck");
    saveDS();
  }

  /* ================= 应用更新 ================= */
  var pendingUpdate = null; /* 查到的新版：{latestVersion, downloadUrl, sha256, releaseNotes} */

  function setUpdateStatus(text) {
    var e = el("yxUpdateStatus");
    if (e) e.textContent = text; /* textContent，不拼 HTML：releaseNotes 是清单里的任意文本 */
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
      DS.lastUpdateCheckAt = Date.now();
      saveDS();
      if (!res || !res.ok) {
        setUpdateStatus("检查失败：" + (res && res.error ? res.error : "未知") + "。清单地址可能还没部署，或网络不通。");
        log("检查更新失败：" + (res && res.error ? res.error : "未知"), "err");
        return;
      }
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
    NATIVE.downloadUpdate({
      downloadUrl: pendingUpdate.downloadUrl,
      sha256: pendingUpdate.sha256,
      fileName: updateFileNameFor(pendingUpdate)
    }).then(function (res) {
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
      setUpdateStatus("下载失败：网络错误。文件已丢弃，没有安装任何东西。");
      if (btn) btn.disabled = false;
    });
  }

  var lastPlan = null;

  function bindDesktopTab() {
    var on = function (id, ev, fn) { var e = el(id); if (e) e.addEventListener(ev, fn); };

    on("yxPauseBtn", "click", function () {
      window.__yxPaused = !window.__yxPaused;
      el("yxPauseBtn").textContent = window.__yxPaused ? "继续" : "暂停";
      log(window.__yxPaused ? "已暂停：当前探针跑完后不再取新 IP" : "已继续", "warn");
    });

    on("yxTopNCopyBtn", "click", function () {
      var n = Math.min(100, Math.max(1, +val("yxTopN") || 10));
      var list = keptResults().slice(0, n);
      if (!list.length) { toast("没有可复制的结果，先跑一次优选"); return; }
      copyText(list.map(function (r) { return r.ip; }).join("\n")).then(function (ok) {
        toast(ok ? ("已复制前 " + list.length + " 个 IP") : "复制失败");
      });
    });

    ["yxLossCap", "yxMinDl", "yxBlockRegions", "yxDlStageEnabled", "yxDlStageTopN", "yxDlStageBytes", "yxDlStageShards",
     "yxScheduleEnabled", "yxScheduleHours", "yxScheduleAutoPush", "yxDnsProvider", "yxCfToken", "yxCfZoneId",
     "yxDnsRecordName", "yxDnsSplit", "yxDnsCtName", "yxDnsCmName", "yxDnsCuName", "yxDnsProxied",
     "yxDnspodToken", "yxDnspodDomain", "yxAliyunKey", "yxAliyunSecret", "yxAliyunDomain",
     "yxTgEnabled", "yxTgToken", "yxTgChatId", "yxTgApiBase",
     "yxUpdateManifestUrl", "yxAutoUpdateCheck"].forEach(function (id) {
      on(id, "change", function () { readDesktopInputs(); syncDesktopInputs(); renderRanking(); renderExport(); });
      on(id, "input", function () { readDesktopInputs(); });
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
      var topIp = top[0].ip;
      var targets = [];
      if (DS.dnsSplit) {
        targets = [
          { name: DS.dnsCtName, type: "A", content: topIp, ttl: 60, proxied: !!DS.dnsProxied },
          { name: DS.dnsCmName, type: "A", content: topIp, ttl: 60, proxied: !!DS.dnsProxied },
          { name: DS.dnsCuName, type: "A", content: topIp, ttl: 60, proxied: !!DS.dnsProxied }
        ];
      } else {
        targets = [{ name: DS.dnsRecordName, type: "A", content: topIp, ttl: 60, proxied: !!DS.dnsProxied }];
      }
      var plan = el("yxDnsPlan");
      if (plan) plan.innerHTML = '<p class="desc">正在预览…</p>';
      el("yxDnsPush").disabled = true;
      NATIVE.dnsPreview(dnsCfg(), targets).then(function (res) {
        if (!res || !res.ok) {
          if (plan) plan.innerHTML = '<p class="desc" style="color:var(--bad)">预览失败：' + esc(res && res.error ? res.error : "未知") + "。检查 Token / Zone ID / 域名是否填对。</p>";
          return;
        }
        lastPlan = res.plan || [];
        var rows = lastPlan.map(function (p) {
          var act = p.action === "create" ? "新增" : (p.action === "update" ? "更新" : "不变");
          var old = p.existing ? esc(p.existing.content) : "—";
          return "<tr><td>" + act + "</td><td>" + esc(p.target.type) + "</td><td>" + esc(p.target.name) + "</td><td>" + old + "</td><td>" + esc(p.target.content) + "</td></tr>";
        }).join("");
        var writes = lastPlan.filter(function (p) { return p.action !== "noop"; }).length;
        if (plan) plan.innerHTML = '<p class="desc">预览变更（共 ' + lastPlan.length + " 条，" + writes + ' 条要改；没点「立即推送」之前什么都不会改）：</p>'
          + '<table style="width:100%;font-size:13px"><tr><th>动作</th><th>类型</th><th>记录名</th><th>现在</th><th>改成</th></tr>' + rows + "</table>";
        el("yxDnsPush").disabled = writes === 0;
        if (writes === 0) log("DNS 预览：记录已是最新，不用改", "ok");
      }).catch(function () {
        if (plan) plan.innerHTML = '<p class="desc" style="color:var(--bad)">预览失败：网络错误</p>';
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

  /* 读回已保存的桌面版设置，再同步一次界面 */
  try {
    NATIVE.getDesktopSettings().then(function (s) {
      if (s && typeof s === "object") {
        Object.keys(DS_DEFAULTS).forEach(function (k) {
          if (s[k] !== undefined) DS[k] = s[k];
        });
        syncDesktopInputs();
        renderRanking();
        renderExport();
      }
      /* 启动时自动查一次更新：每天最多一次，只查不下载；失败也不打扰 */
      try {
        if (DS.autoUpdateCheck && Date.now() - (DS.lastUpdateCheckAt || 0) > 24 * 3600 * 1000) {
          runUpdateCheck(false);
        }
      } catch (e) { /* ignore */ }
    }).catch(function () { /* 用默认值 */ });
  } catch (e) { /* ignore */ }
})();
