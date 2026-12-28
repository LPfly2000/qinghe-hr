#!/bin/zsh
set -eu
umask 077
cd "${0:a:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
unset QH_DB QH_ADMIN_PASSWORD QH_SECURE_COOKIE QH_STAGE QH_DRILL QH_SITE_ORIGIN QH_LINKED_DEMO
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)' 2>/dev/null; then
  echo '请先安装 Node.js 24 或更高版本。'
  exit 1
fi
export PORT=4175
url="http://127.0.0.1:4175"
ready() {
  curl --noproxy '*' -fsS --max-time 2 "$url/api/info" 2>/dev/null | grep -q '"demo":true,"linked":true'
}
if ready; then
  open "$url/"
  exit 0
fi
if curl --noproxy '*' -s --max-time 2 "$url/api/info" >/dev/null; then
  echo '4175 端口上另有服务。请核对运行中的服务后再试。'
  exit 1
fi
node scripts/setup.mjs prepare
node scripts/serve-linked.mjs &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT INT TERM
for i in {1..80}; do
  if ! kill -0 "$pid" 2>/dev/null; then echo '启动失败，请核对 4175 端口。';exit 1;fi
  if ready; then
    open "$url/"
    echo '演示已启动。登录管理员，在右上角打开“手机端”。保留本窗口，按 Control+C 停止。'
    wait "$pid"
    exit 0
  fi
  sleep .2
done
echo '启动超时，请检查服务。'
exit 1
