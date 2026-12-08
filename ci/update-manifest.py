#!/usr/bin/env python3
"""把 CI 刚构建出来的安装包写进 youxuan-desktop/updates.json（发版时在 release job 里跑）。

为什么要这一步：electron-builder 每次重新打包出来的 exe 不是逐字节相同的
（2026-12-05 实测两次构建：94,295,009 与 94,295,008 字节，SHA256 不同），
所以清单里的 sha256 不可能提前写死——只能在真正产出 Release 资产之后现算，
否则用户点「下载更新」会在 SHA256 校验那一步被自己的清单挡下来。

用法（仓库根目录）：
    python3 ci/update-manifest.py --tag v1.3.5 --artifacts artifacts --repo owner/name

规则：
- windows：资产名 youxuan-desktop-<版本>-portable.exe，版本从文件名取（取不到退回 tag 去掉 v）
- android：资产名 youxuan-android-<版本>-release.apk（1.3.17 起正式签名；旧版 debug 也认）
  版本从文件名取；找不到就整条不动
  （安卓版版本号本来就和 windows 不同步，不能拿 tag 硬套）
- 两条的 downloadUrl 统一指 https://github.com/<repo>/releases/latest/download/<文件名>
  （GitHub 的 latest 会指向最新非预发布 Release，资产名必须逐字节一致）
- sha256 现算；updatedAt 写成当前北京时间
- 其余字段（_note / releaseNotes / minVersion / 未知字段）原样保留
退出码：0 = 清单有变或本来一致；1 = 参数/文件问题
"""
import argparse
import hashlib
import json
import pathlib
import re
import sys
from datetime import datetime, timedelta, timezone


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def pick(artifacts: pathlib.Path, pattern: str):
    for p in sorted(artifacts.glob(pattern)):
        if p.is_file():
            return p
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", required=True, help="触发的 tag，如 v1.3.5")
    ap.add_argument("--artifacts", default="artifacts", help="下载产物目录")
    ap.add_argument("--repo", required=True, help="owner/name")
    ap.add_argument("--manifest", default="youxuan-desktop/updates.json")
    ap.add_argument("--dry-run", action="store_true", help="只打印结果，不写文件")
    args = ap.parse_args()

    artifacts = pathlib.Path(args.artifacts)
    if not artifacts.is_dir():
        print("产物目录不存在：%s" % artifacts, file=sys.stderr)
        return 1
    manifest_path = pathlib.Path(args.manifest)
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    tag_ver = args.tag[1:] if args.tag.startswith("v") else args.tag
    changed = []

    exe = pick(artifacts, "youxuan-desktop-*-portable.exe")
    if exe:
        m = re.search(r"youxuan-desktop-(.+)-portable\.exe$", exe.name)
        ver = m.group(1) if m else tag_ver
        entry = data.setdefault("windows", {})
        entry["version"] = ver
        entry["downloadUrl"] = "https://github.com/%s/releases/latest/download/%s" % (args.repo, exe.name)
        entry["sha256"] = sha256_file(exe)
        changed.append("windows %s (%s bytes) %s" % (ver, exe.stat().st_size, entry["sha256"]))
    else:
        print("警告：产物里没有 youxuan-desktop-*-portable.exe，windows 条目未改", file=sys.stderr)

    apk = pick(artifacts, "youxuan-android-*-release.apk") or pick(artifacts, "youxuan-android-*-debug.apk")
    if apk:
        m = re.search(r"youxuan-android-(.+)-(?:release|debug)\.apk$", apk.name)
        ver = m.group(1) if m else data.get("android", {}).get("version", tag_ver)
        entry = data.setdefault("android", {})
        entry["version"] = ver
        entry["downloadUrl"] = "https://github.com/%s/releases/latest/download/%s" % (args.repo, apk.name)
        entry["sha256"] = sha256_file(apk)
        changed.append("android %s (%s bytes) %s" % (ver, apk.stat().st_size, entry["sha256"]))
    else:
        print("提示：产物里没有 youxuan-android-*-release.apk（或旧的 -debug.apk），android 条目保持原样")

    if not changed:
        print("没有任何条目可更新", file=sys.stderr)
        return 1

    data["updatedAt"] = datetime.now(timezone(timedelta(hours=8))).replace(microsecond=0).isoformat()
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if args.dry_run:
        print(text)
    else:
        manifest_path.write_text(text, encoding="utf-8")
    for line in changed:
        print("已写入：" + line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
