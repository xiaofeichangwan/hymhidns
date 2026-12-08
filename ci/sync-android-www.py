#!/usr/bin/env python3
"""sync-android-www.py — 把桌面版渲染器同步成安卓 www 副本（1.3.6 起）

为什么不再直接 cp
------------------
桌面版与安卓共用一份渲染器，但桌面版多了「去程路由」这类只有 Electron 原生
桥接才做得了的面板。以前 `ci/android-debug-apk.sh` 直接 `cp renderer/*.js
www/`，结果 APK 里也带着路由面板和路由代码——虽然运行时 __yxRouteReady 为
false 不显示按钮，但「没有桥接就不渲染入口」这条要求靠运行时兜底不够干净。

这个脚本只做一件事：从当前 renderer/index.html + renderer/desktop.js 里
删掉桌面专属的「去程路由」块，写进 android-app/www/，再同步一份到
android/app/src/main/assets/public/。每处删除都断言锚点存在且只匹配一次，
锚点变了就报错退出，不会静默留下半截代码。

注意：这里删除的是「去程路由」块；WS 握手探测、代理识别、下载段这些也都
是桌面专属，但它们在 desktop.js 里都有 `if (!NATIVE.xxx) return` 的运行时
兜底，安卓桥接没有对应方法时会整段跳过，因此不删（删了以后两边 diff 反而
更大，维护成本更高）。
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DESKTOP = os.path.join(ROOT, "youxuan-desktop")
RENDERER = os.path.join(DESKTOP, "renderer")
APP = os.path.join(DESKTOP, "android-app")
WWW = os.path.join(APP, "www")
ASSETS = os.path.join(APP, "android", "app", "src", "main", "assets", "public")


def read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def write(p, text):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)


def cut(text, start, end, label):
    """删除 [start, end) 之间的内容；start / end 都必须恰好出现一次。"""
    if text.count(start) != 1:
        print(f"FAIL [{label}]: start anchor found {text.count(start)} times", file=sys.stderr)
        sys.exit(1)
    if text.count(end) != 1:
        print(f"FAIL [{label}]: end anchor found {text.count(end)} times", file=sys.stderr)
        sys.exit(1)
    a = text.index(start)
    b = text.index(end, a)
    if b <= a:
        print(f"FAIL [{label}]: end anchor before start", file=sys.stderr)
        sys.exit(1)
    print(f"ok [{label}]: removed {text.count(chr(10), a, b)} lines")
    return text[:a] + text[b:]


def strip_html(html):
    # 1) 路由面板的 CSS（从注释到 </style> 之前）
    html = cut(
        html,
        "  /* 去程路由（桌面版原生 traceroute）：结果条 + 逐跳链条 + 三网精品标签 */",
        "</style>",
        "HTML route CSS",
    )
    # 2) 结果页的路由面板（#yxRouteBar 整块）
    html = cut(
        html,
        '      <div class="routebar" id="yxRouteBar" style="display:none">',
        '      <div id="rankingEmpty" class="empty-panel">',
        "HTML route panel",
    )
    # 3) 结果行的「验路由」按钮
    line = (
        "    +((typeof window!==\"undefined\" && window.__yxRouteReady && r.ip)? "
        "'<button type=\"button\" class=\"iconbtn\" data-route=\"'+esc(r.ip)+'\" "
        "aria-label=\"验 '+esc(r.ip)+' 的去程路由\" title=\"验去程路由（本机 → 该 IP）\">'+ICONS.route+\"</button>\" : \"\")\n"
    )
    if html.count(line) != 1:
        print("FAIL [HTML route button]: anchor not found exactly once", file=sys.stderr)
        sys.exit(1)
    html = html.replace(line, "")
    print("ok [HTML route button]")
    # 4) 行按钮的 data-route 监听
    html = cut(
        html,
        "  /* 去程路由：桌面版原生 traceroute（网页/安卓没有桥接时按钮根本不渲染） */",
        '  scope.querySelectorAll("[data-save]").forEach(function(b){',
        "HTML route bind",
    )
    # 5) ICONS.route（面板删了以后没人引用）
    icon = "  route: svgIcon('<circle cx=\"5\" cy=\"6\" r=\"2\"/><circle cx=\"19\" cy=\"6\" r=\"2\"/><circle cx=\"19\" cy=\"18\" r=\"2\"/><path d=\"M7 6h6a4 4 0 0 1 4 4v4\"/>', 18),\n"
    if html.count(icon) != 1:
        print("FAIL [HTML ICONS.route]: anchor not found exactly once", file=sys.stderr)
        sys.exit(1)
    html = html.replace(icon, "")
    print("ok [HTML ICONS.route]")
    # 6) 1.3.7 狩猎辅助脚本（并发池 / 记录表 / P0 预设）：只服务桌面路由面板，安卓不加载
    hunt = '<script src="./tracehunt.js"></script>\n'
    if html.count(hunt) != 1:
        print("FAIL [HTML tracehunt script]: anchor not found exactly once", file=sys.stderr)
        sys.exit(1)
    html = html.replace(hunt, "")
    print("ok [HTML tracehunt script]")
    return html


def strip_js(js):
    js = cut(
        js,
        "  /* ================= 去程路由（原生 traceroute / nexttrace，桌面版专属） =================",
        "  /* ================= 启动 =================",
        "JS route section",
    )
    js = cut(
        js,
        "  /* 去程路由面板（只有原生桥接存在时才启用） */\n  try { initRouteSection(); } catch (e) { /* ignore */ }\n\n",
        "  /* 读回已保存的桌面版设置，再同步一次界面 */",
        "JS route init call",
    )
    return js


def main():
    html = strip_html(read(os.path.join(RENDERER, "index.html")))
    js = strip_js(read(os.path.join(RENDERER, "desktop.js")))
    bridge = read(os.path.join(RENDERER, "youxuan-native-android.js"))

    for base in (WWW, ASSETS):
        write(os.path.join(base, "index.html"), html)
        write(os.path.join(base, "desktop.js"), js)
        write(os.path.join(base, "youxuan-native-android.js"), bridge)
        # 1.3.17：渲染器新增的 UMD 辅助模块（边缘分离 / 按线建池 / 429 轮换）也要一起同步
        for name in ("edgeplan.js", "linepool.js", "source-rotate.js"):
            write(os.path.join(base, name), read(os.path.join(RENDERER, name)))
        print("written:", base)

    print(f"android www: {len(html)} bytes html, {len(js)} bytes js")


if __name__ == "__main__":
    main()
