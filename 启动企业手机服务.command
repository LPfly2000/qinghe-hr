#!/bin/zsh
set -eu
umask 077
cd "${0:a:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
unset QH_DB QH_ADMIN_PASSWORD QH_STAGE QH_DRILL QH_SITE_ORIGIN QH_LINKED_DEMO
export QH_DEMO=0 QH_SECURE_COOKIE=1 PORT=4174
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)' 2>/dev/null; then
  echo '请先安装 Node.js 24 或更高版本。'
  exit 1
fi
if [[ ! -s data/company.sqlite ]]; then
  echo '请先通过“初始化企业库.command”建立企业库、设置初始口令并关闭首次服务。'
  exit 1
fi
if curl --noproxy '*' -s --max-time 2 http://127.0.0.1:4174/api/info >/dev/null; then
  echo '4174 上已有服务。请确认已关闭本机初始化服务，避免重复启动。'
  exit 1
fi
echo '仅使用当前项目的 data/company.sqlite。请先配好企业 HTTPS 域名和同机反向代理，详见 docs/手机与工作台联动.md。'
IFS= read -r 'site?企业站点根地址（例如 https://hr.example.com） '
node scripts/setup.mjs prepare
export QH_SITE_ORIGIN="$site"
exec node scripts/serve-company.mjs
