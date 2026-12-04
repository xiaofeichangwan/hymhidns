#!/usr/bin/env bash
# 单元测试（node --test）：CI 的 test job 和本地都跑这一个脚本。
# 用法：bash ci/test.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# 工作流正本（ci/workflow-ci-and-build.yml）与仓库里生效的那份是否一致。
# 仓库连接的 GitHub App 没有 workflows 权限，改不了 .github/workflows/，
# 正本改了就得人手动复制过去；不一致就在这里提醒一句，不让它静默过期。
if [ -f "$repo_root/ci/workflow-ci-and-build.yml" ] && [ -f "$repo_root/.github/workflows/ci-and-build.yml" ]; then
  if ! cmp -s "$repo_root/ci/workflow-ci-and-build.yml" "$repo_root/.github/workflows/ci-and-build.yml"; then
    echo "::warning title=工作流正本未同步::ci/workflow-ci-and-build.yml 与 .github/workflows/ci-and-build.yml 不一致，请把正本内容覆盖到后者"
    echo "警告：ci/workflow-ci-and-build.yml 与 .github/workflows/ci-and-build.yml 不一致" >&2
  fi
fi

# 两个历史测试文件（test/v131-overview.test.js、test/v135-n1-n9.test.js）写死了
# 作者本机的绝对路径 /home/hatch/workspace/hymhidns-deploy/youxuan/index.html。
# 这里把该路径指向当前的 checkout，测试源文件不用改。
# 以后把 WEB_PATH 改成可用环境变量覆盖时，这一段可以删掉。
if [ ! -e /home/hatch/workspace/hymhidns-deploy ]; then
  if ! { mkdir -p /home/hatch/workspace && ln -sfn "$repo_root" /home/hatch/workspace/hymhidns-deploy; } 2>/dev/null; then
    if command -v sudo >/dev/null 2>&1; then
      sudo mkdir -p /home/hatch/workspace
      sudo ln -sfn "$repo_root" /home/hatch/workspace/hymhidns-deploy
    else
      echo "警告：没能建立 /home/hatch/workspace/hymhidns-deploy 软链，v131/v135 两项测试会因路径缺失失败" >&2
    fi
  fi
fi

cd "$repo_root/youxuan-desktop"
npm ci --no-audit --no-fund
npm test
