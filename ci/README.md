# ci/ — 云端构建（GitHub Actions）

| 文件 | 作用 |
|---|---|
| `workflow-ci-and-build.yml` | 工作流正本。**必须复制到 `.github/workflows/ci-and-build.yml` 才会生效**（原因见文件头：仓库连接的 GitHub App 没有 `workflows` 权限，推送 `.github/workflows/` 会被 GitHub 拒绝）。 |
| `test.sh` | `npm ci` + `npm test`（635 项单元测试）。 |
| `purity-check.mjs` | 来源注册表脚本化验纯：逐条 PASS/FAIL + 隔离池分组状态 + 定版待测批次（`--strict` 有 FAIL 时退出码 1）。 |
| `isolated-dedupe.mjs` | 隔离池对正式池全量去重：命中标 `in-formal-pool`（不进待测、不重测），blocked 不被覆盖；`--write` 写回注册表，`--check` 复验。 |
| `android-debug-apk.sh` | 同步渲染器 → `npx cap sync android` → `gradle assembleDebug` → APK 落到 `out/`。 |
| `windows-portable-exe.ps1` | `npm ci` → `electron-builder --win portable` → exe 落到 `out/`。 |

## 放好工作流之后

1. **跑测试**：push 到 main 或开 PR 自动跑；也能在 Actions 页手动跑。
2. **打安卓 APK / Windows exe**：Actions → `CI & Build` → `Run workflow`。
   产物在该次运行的 Artifacts 里下载（安卓 `youxuan-android-<版本>-debug.apk`，
   Windows `youxuan-desktop-<版本>-portable.exe`）。
3. **发版**：推 `v*` 标签（如 `v1.3.5`），两个产物自动附加到对应 Release。

GitHub Pages 按 main 分支根目录传统部署，本目录与工作流都不参与 Pages 构建，
不影响 hym.hidns.vip。

## 本机也能用

```bash
bash ci/test.sh                      # Linux/macOS/WSL
bash ci/android-debug-apk.sh         # 需 JDK 21 + Android SDK 35 + gradle 8.11.1
pwsh -File ci/windows-portable-exe.ps1   # Windows + Node 22
```

## 已知的测试前置

- `youxuan-desktop/test/fixtures/{key,cert}.pem`：自签 localhost 证书夹具，仅供
  probe / ws-probe 测试连本机 TLS 用，不是真密钥（见同目录 README）。源码导入时漏了，
  已补进仓库。
- `test/v131-overview.test.js` 与 `test/v135-n1-n9.test.js` 里写死了作者本机路径
  `/home/hatch/workspace/hymhidns-deploy/youxuan/index.html`；`ci/test.sh` 会把这个
  路径统一从 `youxuan-desktop/config/index.js` 的 `paths` 取；需要指向别的 checkout 用 `YOUXUAN_REPO_ROOT` / `YOUXUAN_WEB_PATH`（1.3.17 起 `WEB_PATH` 只是配置层的兼容名）。
