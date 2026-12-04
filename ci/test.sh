#!/usr/bin/env bash
# 单元测试（node --test）：CI 的 test job 和本地都跑这一个脚本。
# 用法：bash ci/test.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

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
