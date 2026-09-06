#!/usr/bin/env bash
#
# Runs the realtime e2e tests through a real Cloudflare Tunnel rather than localhost.
#
# The roadmap is blunt about why this exists: WebSockets survive the tunnel but idle
# connections do not, and localhost never drops an idle socket. A suite that only ever
# runs against loopback cannot see the bug class this deployment guarantees, so Phase 3
# is not finished until these have run through the edge at least once.
#
# It uses a *quick tunnel* (`--url`), which needs no Cloudflare account and no DNS: you
# get a throwaway https://<random>.trycloudflare.com through the same edge the real
# hostname would use. Point E2E_BASE_URL at a provisioned `chat.` host instead when you
# have one — the tests are identical either way.
#
#   ./scripts/e2e-tunnel.sh                  # the messaging spec through the edge
#   ./scripts/e2e-tunnel.sh e2e/foo.spec.ts  # something else
#
set -euo pipefail

# Only the realtime spec by default, and not by accident. Cloudflare overwrites
# CF-Connecting-IP with the true client address, so the Phase 1 and 2 tests — which
# isolate themselves by spoofing that header — cannot work behind a real edge. They keep
# their coverage on the local stack, where nothing is in front to overwrite it.
# Every socket-driven spec by default.
#
# Phase 3's is here because localhost never drops an idle socket. Phase 4's because the
# upload cap exists to sit under Cloudflare's request body limit, and only a real edge can
# show whether it does. Phase 5's because presence and typing are entirely socket-driven,
# so a tunnel is the only place their timing is real.
SPEC=("${@:-e2e/messaging.spec.ts e2e/rich-messages.spec.ts e2e/presence-and-mentions.spec.ts}")
# shellcheck disable=SC2206
SPEC=(${SPEC[*]})

: "${DATABASE_URL:=postgres://scromble:scromble@localhost:5432/scromble}"
export DATABASE_URL

WEB_PORT=5173
API_PORT=3000
LOG_DIR="$(mktemp -d)"
PIDS=()

cleanup() {
  local status=$?
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
  if [ "$status" -ne 0 ]; then
    echo "--- logs in $LOG_DIR ---" >&2
    tail -n 30 "$LOG_DIR"/*.log 2>/dev/null >&2 || true
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

wait_for() {
  local what="$1" url="$2" tries="${3:-60}"
  for _ in $(seq 1 "$tries"); do
    if curl -fsS -o /dev/null --max-time 5 "$url"; then return 0; fi
    sleep 1
  done
  echo "timed out waiting for $what at $url" >&2
  return 1
}

# Resolves the tunnel's hostname without going through the system resolver.
#
# A quick tunnel's name is published moments after cloudflared prints it, and plenty of
# networks answer for it late, badly, or never — some simply do not resolve
# `*.trycloudflare.com` at all. That is a property of wherever this happens to run, not
# of the tunnel, so ask a public resolver directly and then tell curl and the browser
# the address. Same hostname, same SNI, same edge; only the lookup is short-circuited.
resolve_tunnel_ip() {
  local host="$1" ip=""
  for _ in $(seq 1 45); do
    for resolver in @1.1.1.1 @8.8.8.8 ""; do
      # shellcheck disable=SC2086
      ip=$(dig +short "$host" $resolver 2>/dev/null | grep -E '^[0-9.]+$' | head -1 || true)
      [ -n "$ip" ] && { echo "$ip"; return 0; }
    done
    sleep 2
  done
  echo "could not resolve $host from any resolver" >&2
  return 1
}

command -v cloudflared >/dev/null || {
  echo "cloudflared is not installed — this test cannot be faked on localhost" >&2
  exit 1
}

# The tunnel first: the app needs to know its own public origin before it starts, since
# the socket handshake refuses any other Origin.
echo "starting quick tunnel..."
cloudflared tunnel --url "http://localhost:${WEB_PORT}" --no-autoupdate \
  >"$LOG_DIR/cloudflared.log" 2>&1 &
PIDS+=($!)

BASE_URL=""
for _ in $(seq 1 60); do
  BASE_URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG_DIR/cloudflared.log" | head -1 || true)
  [ -n "$BASE_URL" ] && break
  sleep 1
done
[ -n "$BASE_URL" ] || { echo "cloudflared never printed a hostname" >&2; exit 1; }
echo "tunnel is $BASE_URL"

pnpm db:migrate >"$LOG_DIR/migrate.log" 2>&1
pnpm db:seed >"$LOG_DIR/seed.log" 2>&1

NODE_ENV=test LOG_LEVEL=error APP_BASE_URL="$BASE_URL" \
  pnpm --filter @scromble/api dev >"$LOG_DIR/api.log" 2>&1 &
PIDS+=($!)

# Vite refuses a Host header it does not recognise; the tunnel sends its own.
VITE_ALLOWED_HOSTS="$(echo "$BASE_URL" | sed -e 's#https://##')" \
  pnpm --filter @scromble/web dev >"$LOG_DIR/web.log" 2>&1 &
PIDS+=($!)

wait_for "the API" "http://localhost:${API_PORT}/health"
wait_for "the web server" "http://localhost:${WEB_PORT}/"
# And through the edge, which is the only hop that actually matters here.
TUNNEL_HOST="${BASE_URL#https://}"
TUNNEL_IP="$(resolve_tunnel_ip "$TUNNEL_HOST")"
echo "$TUNNEL_HOST resolves to $TUNNEL_IP"

wait_for_tunnel() {
  for _ in $(seq 1 90); do
    if curl -fsS -o /dev/null --max-time 10 \
      --resolve "${TUNNEL_HOST}:443:${TUNNEL_IP}" "${BASE_URL}/health"; then
      return 0
    fi
    sleep 2
  done
  echo "timed out reaching ${BASE_URL}/health through the edge" >&2
  return 1
}
wait_for_tunnel

# Chromium ships its own resolver and would repeat the same lookup we just worked
# around. Hand it the address instead.
export E2E_HOST_RESOLVER_RULES="MAP $TUNNEL_HOST $TUNNEL_IP"

# Fewer workers than the local run uses. A quick tunnel is one connection to Cloudflare,
# and the specs it carries are the ones that assert on timing — sub-second fan-out most
# obviously. Saturating the tunnel would make those fail for a reason that has nothing to
# do with the app, which is the opposite of what running them here is for.
echo "running ${SPEC[*]} through $BASE_URL"
E2E_BASE_URL="$BASE_URL" pnpm exec playwright test "${SPEC[@]}" --reporter=list --workers=2
