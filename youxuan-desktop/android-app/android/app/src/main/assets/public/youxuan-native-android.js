/**
 * youxuan-native-android.js — Android 桥接脚本（原创）。
 *
 * 把 Capacitor 原生插件 YouxuanProbe 包装成与桌面版 preload 完全一致的
 * window.youxuanNative 契约，渲染器（../renderer/，与桌面版共用）不用改
 * 一行代码就能在 Android 上跑。
 *
 * 用法：渲染器 index.html 在加载 desktop.js 之前先加载本文件。
 *   <script src="youxuan-native-android.js"></script>
 * 非 Capacitor 环境（桌面 Electron / 纯浏览器）下本文件什么也不做，
 * window.youxuanNative 由各平台自己的 preload/桥接提供。
 *
 * 契约（与桌面版 preload 完全相同，渲染器两边共用同一套调用方式；
 * Android 桥接层内部把 cfg 丢弃，改用原生 SharedPreferences 里的设置）：
 *   probe(ip, timeoutMs) / download(ip, opts) / resolve(host)
 *   getDesktopSettings() / setDesktopSettings(patch)
 *   dnsListRecords(cfg) / dnsPreview(cfg, targets) / dnsPush(cfg, plan)
 *   notifyTelegram(cfg, text) / openExternal(url)
 *   checkUpdate(manifestUrl) / downloadUpdate({downloadUrl, sha256, fileName})
 * 每个方法都返回 Promise，失败时 resolve { ok:false, error }（不断链，
 * 与桌面版行为一致；openExternal 成功时 resolve undefined）。
 *
 * 设置键（存在原生 SharedPreferences，明文，app 私有——与桌面版
 * userData JSON 同等强度）：
 *   cfToken, cfZoneId, dnsRecordName,
 *   telegramBotToken, telegramChatId, telegramApiBaseUrl（可选）
 */
(function () {
  'use strict';

  // 只在 Capacitor 环境里生效；否则静默退出，不污染 window。
  var Capacitor = window.Capacitor;
  if (!Capacitor || !Capacitor.Plugins || !Capacitor.Plugins.YouxuanProbe) {
    return;
  }
  var Native = Capacitor.Plugins.YouxuanProbe;

  function toError(err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }

  // 插件层已经 resolve {ok:false}，这里只把真正的调用异常也包成同样形状。
  function wrap(promise) {
    return Promise.resolve(promise).catch(toError);
  }

  window.youxuanNative = {
    platform: 'android',

    probe: function (ip, timeoutMs, opts) {
      opts = opts || {};
      var call = { ip: ip, timeoutMs: timeoutMs || 3000 };
      /* 1.3.6 逐端口探测：端口合法才带给原生层（默认 443） */
      var p = Math.round(+opts.port);
      if (isFinite(p) && p >= 1 && p <= 65535) call.port = p;
      return wrap(Native.probe(call));
    },

    download: function (ip, opts) {
      opts = opts || {};
      var call = {
        ip: ip,
        bytes: opts.bytes || 10 * 1024 * 1024,
        shards: opts.shards || 4,
        timeoutMs: opts.timeoutMs || 15000
      };
      var p = Math.round(+opts.port);
      if (isFinite(p) && p >= 1 && p <= 65535) call.port = p;
      return wrap(Native.download(call));
    },

    resolve: function (host) {
      return wrap(Native.resolve({ host: host }));
    },

    getDesktopSettings: function () {
      return wrap(Native.getDesktopSettings({}));
    },

    setDesktopSettings: function (patch) {
      // patch 的字段直接作为调用参数，原生层用整段 JSON 合并保存。
      return wrap(Native.setDesktopSettings(patch || {}));
    },

    // 与桌面版 preload 同一签名：cfg 由渲染器传入，Android 侧忽略 cfg，
    // 改用原生 SharedPreferences 里的设置（Token 等存在本机，不经过 WebView）。
    dnsListRecords: function (cfg) {
      return wrap(Native.dnsListRecords({}));
    },

    dnsPreview: function (cfg, targets) {
      return wrap(Native.dnsPreview({ topIps: targets || [] }));
    },

    dnsPush: function (cfg, plan) {
      return wrap(Native.dnsPush({ plan: plan || [] }));
    },

    notifyTelegram: function (cfg, text) {
      return wrap(Native.notifyTelegram({ text: text || '' }));
    },

    /* 1.3.7 应用内更新：checkUpdate 只拉清单比版本；downloadUpdate 下载 APK、
       验 SHA256，对上才调系统安装器（用户在系统界面确认，绝不静默安装）。
       1.3.6 只把这两个方法写进了 android-app/src/ 的副本，那份不参与构建
       （ci/sync-android-www.py 读的是本文件），所以 APK 里一直没有更新入口——
       两份口径以本文件为准，android-app/src/ 的副本已删。 */
    checkUpdate: function (manifestUrl) {
      return wrap(Native.checkUpdate({ manifestUrl: manifestUrl || '' }));
    },

    downloadUpdate: function (opts) {
      opts = opts || {};
      return wrap(Native.downloadUpdate({
        downloadUrl: opts.downloadUrl || '',
        sha256: opts.sha256 || '',
        fileName: opts.fileName || ''
      }));
    },

    openExternal: function (url) {
      return wrap(Native.openExternal({ url: url }));
    }
  };
})();
