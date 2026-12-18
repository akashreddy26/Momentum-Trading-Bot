#!/usr/bin/env bash
set -euo pipefail
set +x
config=${1:-/etc/tommy/config.json}
cd /opt/tommy
node apps/web/kite-cli.ts login "$config" --url
read -rsp 'Fresh request_token from your Kite redirect: ' request
echo
printf '%s' "$request" | node apps/web/kite-cli.ts login "$config"
