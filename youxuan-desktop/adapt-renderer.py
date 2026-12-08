#!/usr/bin/env python3
"""Adapt the web optimizer copy for the desktop app.

Reads renderer/index.html (a byte copy of the web artifact source), applies
small, clearly-marked __DESKTOP__ edits, and writes it back.
The live web version is NEVER touched by this script.
Every replacement asserts exactly one match; the script fails loudly otherwise.

NOTE (2026-12-04): this script is baselined on web v23. The v25 sync was
applied surgically (see v25-sync-worklog.md), NOT by re-running this script:
its E16/E17 anchors no longer match the v25-synced renderer. Do NOT re-run
it against the current renderer without re-baselining the anchors first.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(HERE, "config", "app.json"), encoding="utf-8") as _f:
    _CFG = json.load(_f)
PATH = os.path.join(HERE, _CFG.get("paths", {}).get("rendererHtml", "renderer/index.html"))

with open(PATH, encoding="utf-8") as f:
    src = f.read()

ORIG_LEN = len(src)


def rep(old, new, count=1, label=""):
    global src
    n = src.count(old)
    if n != count:
        print(f"FAIL [{label}]: expected {count} match(es), found {n}")
        print("--- old snippet (first 200 chars) ---")
        print(old[:200])
        sys.exit(1)
    src = src.replace(old, new)
    print(f"ok [{label}]")


# E1. title
rep("<title>在线优选静态版</title>",
    "<title>在线优选桌面版</title>", label="E1 title")

# E2. load the Android bridge (no-op on Electron) + desktop.js before </body>
rep("</body>",
    '<script src="./youxuan-native-android.js"></script>\n<script src="./desktop.js"></script>\n</body>',
    label="E2 script tags")

# E3. probeOnce: delegate to native when the bridge exists
rep("""function probeOnce(ip, timeoutMs, signal){
  return new Promise(function(resolve){""",
    """function probeOnce(ip, timeoutMs, signal){
  /* __DESKTOP__ 桌面版：有原生桥接时走主进程/原生插件的真实 TCP/TLS 探测
     （见 desktop.js 的 __yxNativeProbeOnce），没有桥接时走下面原有的浏览器 fetch 探测 */
  if(window.youxuanNative && typeof window.__yxNativeProbeOnce==="function"){
    return window.__yxNativeProbeOnce(ip, timeoutMs, signal);
  }
  return new Promise(function(resolve){""",
    label="E3 probeOnce native branch")

# E4. helpers after probeOnce: merge native meta + native tags
rep("""      finish(Math.round(elapsed));
    });
  });
}""",
    """      finish(Math.round(elapsed));
    });
  });
}
/* __DESKTOP__ 原生探测的附加字段（TCP/TLS/colo）合并到结果对象；没有原生数据时原样返回 */
function __yxMergeMeta(r){
  var m=(window.__yxNativeMeta||{})[r.ip];
  if(m){
    if(typeof m.tcp==="number") r.tcp=m.tcp;
    if(typeof m.tls==="number") r.tls=m.tls;
    if(m.colo) r.colo=m.colo;
    if(m.loc) r.loc=m.loc;
  }
  return r;
}
/* __DESKTOP__ 桌面版原生探测的附加标签（TCP/TLS/colo），没有原生数据时返回空串 */
function nativeTagsHtml(r){
  var t="";
  if(typeof r.tcp==="number") t+='<span class="tcptag" title="真实 TCP 建连延迟（桌面版原生实测）">TCP '+r.tcp+'ms</span>';
  if(typeof r.tls==="number") t+='<span class="tcptag" title="TLS 握手耗时（桌面版原生实测）">TLS '+r.tls+'ms</span>';
  if(r.colo) t+='<span class="tcptag" title="落地节点（桌面版原生追踪探测 /cdn-cgi/trace 读到）">'+esc(r.colo)+'</span>';
  return t;
}""",
    label="E4 native helpers")

# E5. screening: merge native meta into the result object
rep("      byIp.set(entry.ip, {ip:entry.ip, region:entry.region, ok:ms!=null, avg:ms, samples:ms!=null?[ms]:[], att:1, fail:ms!=null?0:1});",
    "      byIp.set(entry.ip, __yxMergeMeta({ip:entry.ip, region:entry.region, ok:ms!=null, avg:ms, samples:ms!=null?[ms]:[], att:1, fail:ms!=null?0:1}));",
    label="E5 screening merge")

# E6. refine: merge native meta into the result object
rep("""        byIp.set(r.ip, {ip:r.ip, region:r.region, ok:med!=null, avg:med, samples:samples,
          att:(typeof r.att==="number"? r.att : 1)+2, fail:(typeof r.fail==="number"? r.fail : 0)+extraFails});""",
    """        byIp.set(r.ip, __yxMergeMeta({ip:r.ip, region:r.region, ok:med!=null, avg:med, samples:samples,
          att:(typeof r.att==="number"? r.att : 1)+2, fail:(typeof r.fail==="number"? r.fail : 0)+extraFails}));""",
    label="E6 refine merge")

# E7. rankDlHtml: real per-IP download (desktop) first
rep("""function rankDlHtml(r){
  var v=pxSpeedOf(r.ip);""",
    """function rankDlHtml(r){
  /* __DESKTOP__ 桌面版优先显示原生实测的逐 IP 下载速度 */
  if(typeof r.dl==="number" && isFinite(r.dl)) return '<span class="dltag" title="该 IP 的真实逐 IP 下载速度（桌面版原生实测）">↓ '+r.dl+" Mbps</span>";
  var v=pxSpeedOf(r.ip);""",
    label="E7 rankDlHtml")

# E8. dlValueOf: real per-IP download (desktop) first
rep("""function dlValueOf(r){
  var v=pxSpeedOf(r.ip);""",
    """function dlValueOf(r){
  /* __DESKTOP__ 桌面版优先取原生实测的逐 IP 下载速度 */
  if(typeof r.dl==="number" && isFinite(r.dl)) return r.dl;
  var v=pxSpeedOf(r.ip);""",
    label="E8 dlValueOf")

# E9. sortAlive speed mode: use dlValueOf (desktop real download first)
rep("      var sa=pxSpeedOf(a.ip), sb=pxSpeedOf(b.ip);",
    "      /* __DESKTOP__ 桌面版：dlValueOf 优先取原生实测的 r.dl，其次榜单速度，最后线路速度 */\n      var sa=dlValueOf(a), sb=dlValueOf(b);",
    label="E9 speed sort")

# E10. history: 100 runs instead of 8
rep("var HISTORY_KEEP = 8, HISTORY_SNAP_KEEP = 200, ASSETS_KEEP = 200;",
    "var HISTORY_KEEP = 100, HISTORY_SNAP_KEEP = 200, ASSETS_KEEP = 200; /* __DESKTOP__ 桌面版：历史保留 30 天、最多 100 次（网页版是 8 次） */",
    label="E10 history keep")

# E11. runs in-memory cap 20 -> 100
rep("    if(runs.length>20) runs.length=20;",
    "    if(runs.length>100) runs.length=100; /* __DESKTOP__ */",
    label="E11 runs cap")

# E12. CSV: add tcp_ms / tls_ms columns
rep('    var lines=["ip,port,region,region_name,city,latency_ms,loss_pct,download_mbps,colo,source,asn,carrier,line,premium"];',
    '    var lines=["ip,port,region,region_name,city,latency_ms,tcp_ms,tls_ms,loss_pct,download_mbps,colo,source,asn,carrier,line,premium"]; /* __DESKTOP__ 增加 tcp_ms / tls_ms 两列 */',
    label="E12 csv header")
rep("""      lines.push([r.ip, port, effCc(r)||"", regionName(effCc(r)), (r.geo? r.geo.city : ""), (r.avg==null? "" : r.avg), (lp==null? "" : lp),""",
    """      lines.push([r.ip, port, effCc(r)||"", regionName(effCc(r)), (r.geo? r.geo.city : ""), (r.avg==null? "" : r.avg), (r.tcp==null? "" : r.tcp), (r.tls==null? "" : r.tls), (lp==null? "" : lp),""",
    label="E12 csv row")

# E13. history snapshot: keep real per-IP download instead of overwriting with board speed
rep("      y.dl=(Object.prototype.hasOwnProperty.call(pxSpeedByIp, x.ip)? pxSpeedByIp[x.ip] : null);",
    "      /* __DESKTOP__ 桌面版：优先保留原生实测的逐 IP 下载速度，其次榜单速度 */\n      y.dl=(typeof x.dl===\"number\" && isFinite(x.dl)? x.dl : (Object.prototype.hasOwnProperty.call(pxSpeedByIp, x.ip)? pxSpeedByIp[x.ip] : null));",
    label="E13 snapshot dl")

# E14. resultRow: native TCP/TLS/colo tags
rep('+(dlHtml||"")+lossHtml(r)+tag+lineTagsHtml(r)+"</span>"',
    '+(dlHtml||"")+lossHtml(r)+tag+lineTagsHtml(r)+nativeTagsHtml(r)+"</span>"',
    label="E14 row tags")

# E15. runPool: pause support (desktop)
rep("""function runPool(items, concurrency, signal, worker){
  var idx=0;
  function lane(){
    if(signal.aborted || idx>=items.length) return Promise.resolve();
    var item=items[idx++];
    return worker(item).then(lane);
  }""",
    """function runPool(items, concurrency, signal, worker){
  var idx=0;
  /* __DESKTOP__ 暂停：桌面版点「暂停」后，已取出的继续跑完，未取出的等恢复再取；停止（abort）时立即退出等待 */
  function waitIfPaused(){
    if(!window.__yxPaused) return Promise.resolve();
    return new Promise(function(res){
      var t=setInterval(function(){
        if(signal.aborted || !window.__yxPaused){ clearInterval(t); res(); }
      }, 200);
    });
  }
  function lane(){
    if(signal.aborted || idx>=items.length) return Promise.resolve();
    var item=items[idx++];
    return waitIfPaused().then(function(){
      if(signal.aborted) return;
      return worker(item);
    }).then(lane);
  }""",
    label="E15 pause in runPool")

# E16. runTest final step: download stage (stage 4) before finalizing
rep("""  }).then(function(done){
    if(!done) { renderAll(); return; }
    var finalResults=sortAlive(Array.from(done.byIp.values()).filter(function(r){return r.ok;}), "quality")""",
    """  }).then(function(done){
    if(!done) { renderAll(); return; }
    /* __DESKTOP__ 下载段（第四段）：桌面版开启时，对保留名单前 N 个做原生逐 IP 下载测速，结果写回 r.dl 再定版 */
    var dlStage=(window.youxuanNative && typeof window.__yxDownloadStage==="function")? window.__yxDownloadStage(done.byIp) : Promise.resolve();
    return dlStage.then(function(){
    var finalResults=sortAlive(Array.from(done.byIp.values()).filter(function(r){return r.ok;}), "quality")""",
    label="E16 download stage hook")

# E16b. close the extra .then + after-run hook at the end of runTest
rep("""    identifyUnknownRegions(finalResults, keptIps);
  });
}""",
    """    identifyUnknownRegions(finalResults, keptIps);
    /* __DESKTOP__ 跑完钩子：Telegram 通知、定时自动推送（见 desktop.js） */
    if(typeof window.__yxDesktopAfterRun==="function") window.__yxDesktopAfterRun({kept:keptCount, alive:aliveCount, total:targets.length});
    });
  });
}""",
    label="E16b after-run hook")

# E17. computeGroups: desktop keep filters (loss cap / download threshold / region blocklist)
rep("    return {key:k, name:regionName(k===\"UNKNOWN\"?null:k), alive:sorted, kept:included? sorted.slice(0, Math.max(0,keep)) : [], included:included, avgLatency:avg};",
    """    var keptList=included? sorted.slice(0, Math.max(0,keep)) : [];
    /* __DESKTOP__ 桌面版保留过滤：丢包上限 / 下载阈值 / 地区屏蔽（见 desktop.js 的 __yxKeepFilter，没有桥接时不过滤） */
    if(typeof window.__yxKeepFilter==="function") keptList=keptList.filter(window.__yxKeepFilter);
    return {key:k, name:regionName(k==="UNKNOWN"?null:k), alive:sorted, kept:keptList, included:included, avgLatency:avg};""",
    label="E17 keep filters")

# E18. NAV: add the desktop tab
rep('  {key:"settings", label:"设置", icon:ICONS.gear}\n];',
    '  {key:"settings", label:"设置", icon:ICONS.gear},\n  {key:"desktop", label:"桌面版", icon:ICONS.refresh} /* __DESKTOP__ */\n];',
    label="E18 nav entry")

# E19. desktop view container (filled at runtime by desktop.js)
anchor = "  </div>\n</main>"
n = src.count(anchor)
if n != 1:
    print(f"FAIL [E19 view anchor]: expected 1 match, found {n}")
    sys.exit(1)
src = src.replace(anchor,
                  '    <!-- ======= 桌面版（原生功能，内容由 desktop.js 在运行时填充） ======= -->\n    <div class="view hidden" id="view-desktop"></div>\n' + anchor)
print("ok [E19 view container]")

# E20. CSS for native tags
rep("</style>",
    "  .tcptag{display:inline-flex;align-items:center;border-radius:6px;background:rgba(91,124,255,.15);padding:2px 6px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px;font-weight:600;color:#9db4ff;flex:none;white-space:nowrap}\n</style>",
    label="E20 tcptag css")

# E21. settings text: history retention 8 -> 100 runs / 30 days (desktop copy)
n = src.count("最近 8 次")
if n != 3:
    print(f"FAIL [E21 history text]: expected 3 matches, found {n}")
    sys.exit(1)
src = src.replace("最近 8 次", "最近 100 次（30 天内）")
print("ok [E21 history text]")

with open(PATH, "w", encoding="utf-8") as f:
    f.write(src)

print(f"done: {ORIG_LEN} -> {len(src)} bytes, {src.count('__DESKTOP__')} __DESKTOP__ markers")
