# config/ — 在线优选配置（1.3.17）

这里是**唯一**允许出现仓库路径、Web 路径、构建产物路径和外部服务默认值的地方。
业务代码、测试、CI 脚本都从这里取；不要再往源码里写死 `/workspace/...`、
`/home/...`、`C:\...` 或 `process.env.WEB_PATH` 这类本机适配（eslint 自定义规则
`youxuan/no-hardcoded-paths` 会直接报错，grep 测试再兜一层）。

## 文件

- `index.js`：路径与配置的加载器（Node 侧）。导出 `paths` / `runtime` / `download` / `webdav`。
- `app.json`：运行配置的安全默认值（仓库里 WebDAV 账号密码为空，下载源是公开端点）。

## 环境变量（只在 `config/index.js` 读取）

| 变量 | 作用 | 默认 |
|---|---|---|
| `YOUXUAN_REPO_ROOT` | 指向另一份 checkout（CI/多工作区） | 本文件上两级 |
| `YOUXUAN_WEB_PATH` | 网页版部署文件 | `<repo>/youxuan/index.html` |
| `WEB_PATH` | 历史兼容名，只在配置层认 | 同上 |
| `YOUXUAN_ACTIVE_WORKFLOW` | 生效中的 GitHub 工作流 | `<repo>/.github/workflows/ci-and-build.yml` |
| `YOUXUAN_RETRY_FAILED_THRESHOLD` | 失败行自动重跑阈值 | `5` |
| `YOUXUAN_AUTO_RETRY_MAX_ROUNDS` | 失败行最多自动重跑次数 | `1` |
| `YOUXUAN_AUTO_INSPECT*` | 自动巡检阈值（下一批 P1-6 复用同一块） | 关闭 / 6 小时 / 5 行 |
| `YOUXUAN_DOWNLOAD_URLS` | 下载测速源，逗号分隔，`{bytes}` 占位 | CF 官方 + 备用 `st.net24.de5.net` |
| `YOUXUAN_DOWNLOAD_ROTATE_ON_429` | 429 时轮换下载源 | `true` |
| `YOUXUAN_WEBDAV_*` | WebDAV 备份地址/账号/路径/自动开关 | 空、关闭 |

## WebDAV 备份范围

只备份 **设置 + 最优 IP 列表**（`webdav.js` 的 `buildBackupPayload`），不备份全量测速
历史。设置里形如 token / password / secret / key 的字段默认脱敏（`includeSecrets=false`），
避免把 Cloudflare Token、DNS Token、Telegram Bot Token 传到第三方 WebDAV；需要完整
迁移时把 `includeSecrets` 设成 true 并自己承担风险。

## 打包

`youxuan-desktop/package.json` 的 `build.files` 已包含 `config/**/*`，Electron 主进程和
preload 打包后仍能读到本目录。
