#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

data="${SOUL_HOME:-$HOME/.local/share/soulstack}"
mkdir -p "$data"
token_file="$data/mobile-token"
if [[ ! -f "$token_file" || "$(wc -c <"$token_file")" -lt 32 ]]; then
  token="$(/usr/bin/openssl rand -hex 32)"
  printf '%s' "$token" >"$token_file"
  chmod 600 "$token_file"
else
  token="$(cat "$token_file")"
fi

ip="$(/usr/sbin/route get default 2>/dev/null | /usr/bin/awk '/interface:/{print $2; exit}' | xargs -I{} /usr/sbin/ipconfig getifaddr {} 2>/dev/null || true)"
if [[ -z "$ip" ]]; then ip='你的 Mac 局域网地址'; fi

echo "SoulStack 移动入口已启用"
echo "手机浏览器地址  http://$ip:4761/?mobileToken=$token"
echo "令牌文件       $token_file"
echo "只在可信私有网络使用。按 Ctrl-C 停止移动入口。"

bash scripts/db.sh
SOULSTACK_BIND="${SOULSTACK_BIND:-0.0.0.0}" \
SOULSTACK_MOBILE_TOKEN="$token" \
exec node server/index.mjs
