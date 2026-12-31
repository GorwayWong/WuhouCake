#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

gateway=$(docker compose ps -q gateway)
test -n "$gateway" || { echo "生产网关未运行，无法重载。" >&2; exit 1; }
image=$(docker inspect --format '{{.Image}}' "$gateway")
public_ip=$(docker inspect --format '{{range .Config.Env}}{{if eq (index (split . "=") 0) "PUBLIC_IP"}}{{index (split . "=") 1}}{{end}}{{end}}' "$gateway")
test -n "$public_ip" || { echo "网关未配置 PUBLIC_IP。" >&2; exit 1; }
# 管理接口只监听网关回环地址。共享网络和只读挂载，维护进程使用独立内存限额。
exec docker run --rm --pull=never --network "container:$gateway" --volumes-from "$gateway:ro" \
  --memory 96m --memory-swap 96m --env "PUBLIC_IP=$public_ip" --entrypoint sh "$image" -ec '
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
    exec caddy reload --force --config /etc/caddy/Caddyfile --adapter caddyfile
  '
