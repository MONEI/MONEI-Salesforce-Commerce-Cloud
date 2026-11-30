#!/usr/bin/env bash
set -euo pipefail

generated=e2e/.generated
origin="${1:?Pass the harness origin URL}"
container="$(docker run -d --network host cloudflare/cloudflared:2026.10.7 \
  tunnel --no-autoupdate --url "$origin")"
echo "$container" > "$generated/tunnel.cid"

# DNS can cache a lookup failure if the hostname is requested before cloudflared registers.
failure='Timed out waiting for cloudflared to register the quick tunnel'
for ((attempt = 0; attempt < 90; attempt++)); do
  logs="$(docker logs "$container" 2>&1)"
  if [[ "$logs" == *'Registered tunnel connection'* ]] && [[ "$logs" =~ https://[a-z0-9-]+\.trycloudflare\.com ]]; then
    url="${BASH_REMATCH[0]}"
    printf 'SFCC_HARNESS_TUNNEL_URL=%s\n' "$url" > "$generated/tunnel.env"
    echo "Tunnel registered at $url"
    exit 0
  fi
  if [[ "$(docker inspect --format '{{.State.Running}}' "$container")" != true ]]; then
    failure='The cloudflared container exited before it registered a tunnel'
    break
  fi
  sleep 1
done

docker logs "$container" > "$generated/tunnel.log" 2>&1
echo "$failure. See $generated/tunnel.log." >&2
exit 1
