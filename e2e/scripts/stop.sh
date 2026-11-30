#!/usr/bin/env bash
set -euo pipefail

generated=e2e/.generated
if [[ -f "$generated/harness.pid" ]]; then
  pid="$(< "$generated/harness.pid")"
  if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && [[ "$(ps -p "$pid" -o args=)" == *" $PWD/test/harness/server.ts" ]]; then
    kill "$pid" 2>/dev/null || ! kill -0 "$pid" 2>/dev/null
  fi
  rm -f "$generated/harness.pid"
fi

if [[ -f "$generated/tunnel.cid" ]]; then
  container="$(< "$generated/tunnel.cid")"
  if ! docker rm -f "$container" >/dev/null; then
    remaining="$(docker ps -aq --no-trunc --filter "id=$container")"
    if [[ -n "$remaining" ]]; then exit 1; fi
  fi
  rm -f "$generated/tunnel.cid"
fi

rm -f "$generated/control.env" "$generated/tunnel.env"
