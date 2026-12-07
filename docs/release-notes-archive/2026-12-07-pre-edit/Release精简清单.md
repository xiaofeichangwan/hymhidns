# 历史 Release 说明精简清单（用户版）

对 `xiaofeichangwan/hymhidns` 的 10 个历史 Release 正文做了统一精简，`v1.3.16` 未动（它本来就是用户版）。

统一格式对齐 `v1.3.16`：标题行写全三端版本 → 桌面版 / 网页版 / 安卓功能条目 → 安装包表格（文件名 / 字节数 / SHA256）→ 更新清单说明 → 本次 CI 链接 → 已知边界。

## 对照表

| Release | 改前 | 改后 | 主要处理 |
| --- | --- | --- | --- |
| v1.3.15 | 4,520 B | 1,812 B | 去掉源名、`QUALITY_SOURCES` / `shared-v6-set` / `ip && op` / `toUpperCase()` 等内部标识；去掉 CI 562 用例与「顺手修了一条测试断言」；保留稳定性复测、手动停止保留结果、复制带端口、表格与 CI |
| v1.3.14 | 4,424 B | 1,546 B | 社区源按「五个社区公开源聚合」表述；`RIPEstat`、`isTrueCfIp`、`cfyesEntries` 等移除；「v6 池核验第 1、2 份」「辣子鸡 73.3%」「CI 540 用例」整段删除；保留 `8.6.112.x` 段过滤边界、日志口径、表格与 CI |
| v1.3.13 | 4,056 B | 1,688 B | 19 个源只按类别描述（社区精选 / 运营商分线 / 镜像与公开接口 / IPv6 专用）；`parsePoolText`、`addToPool`、`finishRouteRun`、CORS 中转细节移除；删除 519 用例清单；保留 `.0` 清洗、无效去噪、/24 精简及实测数字、表格与 CI |
| v1.3.11 | 2,577 B | 1,395 B | 两轮改动拆成 1.3.10 / 1.3.11 两节；`lastHopMs`、`nexttrace --json --tcp`、`by_slot`、`urlHostOf`、`normalizeIpAny`、`ipv6InCidr` 等改为用户视角；两个新源不点名，只写「三网优选源 + IPv6 专用源」；补上 CI 链接 |
| v1.3.9 | 1,620 B | 994 B | `by_slot`、`finishRouteRun()` 改写；删测试套件句；补上 CI 链接 |
| v1.3.8 | 98 B（只有一行） | 909 B | 原文几乎没有内容，按本标签的提交记录补了四条用户可见改动：记录表补「抖动 / 命中次数」、AS23764 改 CTGNet、中途停止不留旧值、更新器走系统代理；补安装包表格与 CI 链接 |
| v1.3.7 | 3,469 B | 1,782 B | 去掉「Rule C」、`transit_single_hop`、`checkUpdate` / `downloadUpdate`、`renderer/…`、`file_paths.xml`、私钥夹具清理等；保留并发、判定口径、九列记录表、P0 46 条、Top N 100、`223.120.*` 冻结；补 CI 链接 |
| v1.3.6 | 1,656 B | 1,138 B | `probeOnce→preload→main→probe`、`fetchWithTimeout`、`YouxuanProbe.java`、`ci/sync-android-www.py` 改为用户视角；保留逐端口探测、阶段漏斗、出站校验、下载进度、金丝雀巡检；补 CI 链接 |
| v1.3.5 | 98 B（只有一行） | 1,101 B | 同上，按提交记录补了五条：一批界面与流程修复、代理徽标修复、合入网页 v31 能力、原生去程路由、更新源改 GitHub Pages / Releases；补表格与 CI 链接 |
| youxuan-desktop-1.2.0 | 93 B（只有 Full Changelog 链接） | 496 B | 首个桌面安装包发布，附 Windows 便携版 + 安卓 Debug APK 表格与已知边界（无 CI 运行记录，故不写） |

## 校验结果

- 全部 11 个 Release（含 `v1.3.16`）扫描：无 `hym.hidns.vip`、无第三方源名、无内部变量 / 函数名、无评审与用例流水账。
- 10 张安装包表格逐一与线上资产核对：文件名、字节数、SHA256 全部一致，无遗漏资产。
- `v1.3.16` 正文与改前逐字节相同，仍为 `Latest`。
- 改前备份在 `work/release-cleanup/backups/`，改后内容在 `work/release-cleanup/clean/` 与 `work/release-cleanup/after/`。

## 需要留意

- `v1.3.5` 与 `v1.3.8` 原文只有一行，改后内容是从各自标签区间的提交记录归纳的（不是原文删减），措辞已尽量按用户视角写；如需更保守，可回滚为一行 + 安装包表格。
- 旧版 `updates.json` 里仍有旧域名与内部说明（不在 Release 正文范围，本次未动）。
