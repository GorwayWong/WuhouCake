#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
pending=letsencrypt/.caddy-reload-pending
docker compose run --rm -T certbot renew --quiet --no-random-sleep-on-renew \
  --deploy-hook 'touch /etc/letsencrypt/.caddy-reload-pending'
if [ -f "$pending" ]; then
  docker compose exec -T gateway caddy reload --force --config /etc/caddy/Caddyfile --adapter caddyfile
  rm -f "$pending"
fi
