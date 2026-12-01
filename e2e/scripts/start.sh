#!/usr/bin/env bash
set -euo pipefail

pnpm build
node --env-file-if-exists=e2e/.env e2e/utils/preflight.ts
bash e2e/scripts/stop.sh

generated=e2e/.generated
umask 077
mkdir -p "$generated"
port="${MONEI_E2E_PORT:-9082}"
if [[ ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || ((port > 65535)); then
  echo 'MONEI_E2E_PORT must be a valid TCP port' >&2
  exit 1
fi
origin="http://127.0.0.1:$port"

trap 'bash e2e/scripts/stop.sh' EXIT
{
  printf 'SFCC_HARNESS_URL=%s\n' "$origin"
  node --input-type=module -e 'import { randomBytes } from "node:crypto"; console.log(`SFCC_HARNESS_TOKEN=${randomBytes(32).toString("hex")}`)'
} > "$generated/control.env"

bash e2e/scripts/tunnel.sh "$origin"
: > "$generated/harness.log"
setsid node --env-file-if-exists=e2e/.env --env-file="$generated/control.env" \
  --env-file="$generated/tunnel.env" "$PWD/test/harness/server.ts" \
  > "$generated/harness.log" 2>&1 < /dev/null &
echo "$!" > "$generated/harness.pid"

for ((attempt = 0; attempt < 50; attempt++)); do
  if [[ "$(< "$generated/harness.log")" == *'Harness listening'* ]]; then
    trap - EXIT
    echo "Harness listening at $origin"
    exit 0
  fi
  if ! kill -0 "$(< "$generated/harness.pid")" 2>/dev/null; then break; fi
  sleep 0.2
done

echo 'Harness failed to start. See e2e/.generated/harness.log.' >&2
exit 1
