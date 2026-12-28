#!/bin/zsh
set -eu
umask 077
cd "${0:a:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)' 2>/dev/null; then
  echo '请先安装 Node.js 24 或更高版本。'
  exit 1
fi
export QH_DEMO=1
unset QH_DB QH_ADMIN_PASSWORD QH_SECURE_COOKIE QH_STAGE QH_DRILL QH_SITE_ORIGIN QH_LINKED_DEMO
export PORT=4173
url="http://127.0.0.1:$PORT"
if curl -sf "$url/api/info" | grep -q '"demo":true' && curl -sf "$url/" | grep -q '青禾人事'; then
  if ! curl -sf "$url/mobile/manifest.webmanifest" | grep -q 'start_url'; then
    echo '4173 上已有旧版演示。保留原演示可使用“启动手机联动演示.command”，升级前请先关闭旧版并备份。'
    exit 1
  fi
  open "$url/"
  exit 0
fi
node scripts/setup.mjs prepare
node server/index.js &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT INT TERM
for i in {1..50}; do
  if ! kill -0 "$pid" 2>/dev/null; then echo "启动失败，请检查 4173 端口。";exit 1;fi
  if curl -sf "$url/api/info" | grep -q '"demo":true'; then
    open "$url/"
    echo "演示已启动。保留本窗口，按 Control+C 停止。"
    wait "$pid"
    exit 0
  fi
  sleep .2
done
echo '启动超时，请检查服务。'
exit 1
