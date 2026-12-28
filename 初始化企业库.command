#!/bin/zsh
set -eu
cd "${0:a:h}"
umask 077
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
unset QH_DB QH_SECURE_COOKIE QH_ADMIN_PASSWORD QH_STAGE QH_DRILL QH_SITE_ORIGIN QH_LINKED_DEMO
export QH_DEMO=0 PORT=4174
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0])>=24?0:1)' 2>/dev/null; then
  echo '请先安装 Node.js 24 或更高版本。'
  exit 1
fi
node scripts/setup.mjs prepare
state="$(node scripts/setup.mjs company)"
if [[ "$state" == 'new' ]]; then
  echo '仅首次创建时设置 admin 密码。请使用独立的强密码。'
  IFS= read -rs 'password?新密码（8 至 128 位） '
  echo
  IFS= read -rs 'repeatPassword?再次输入 '
  echo
  [[ "$password" == "$repeatPassword" ]] || { echo '两次密码不一致，请重新启动。'; exit 1; }
  export QH_ADMIN_PASSWORD="$password"
  unset password repeatPassword
  node scripts/setup.mjs password
fi
echo '服务启动后请在浏览器访问 http://127.0.0.1:4174/，账号 admin。按 Control+C 停止服务。'
exec node server/index.js
