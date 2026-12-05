#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
pending=letsencrypt/.caddy-reload-pending
docker compose run --rm -T certbot renew --quiet --no-random-sleep-on-renew \
  --deploy-hook 'touch /etc/letsencrypt/.caddy-reload-pending'
if [ -f "$pending" ]; then
  ./reload-ip-gateway.sh
  rm -f "$pending"
fi
