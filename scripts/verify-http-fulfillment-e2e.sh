#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

tmpdir=$(mktemp -d)
pg_container="monexus-http-e2e-pg-$$"
redis_container="monexus-http-e2e-redis-$$"
provider_pid=
worker_pid=
cleanup() {
  for pid in "$provider_pid" "$worker_pid"; do
    if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; fi
  done
  wait "$provider_pid" "$worker_pid" 2>/dev/null || true
  docker rm -f "$pg_container" "$redis_container" >/dev/null 2>&1 || true
  rm -rf "$tmpdir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

random_hex() { node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))'; }
# Retain only toolchain and locale variables, so a developer's storage, mail,
# payment and deployment environment cannot reach the fixture processes.
if [[ ${HTTP_E2E_CLEAN_ENV:-} != 1 ]]; then
  trap - EXIT INT TERM
  rmdir "$tmpdir"
  exec env -i PATH="$PATH" HOME="$HOME" TERM="${TERM:-dumb}" HTTP_E2E_CLEAN_ENV=1 bash "$PWD/scripts/verify-http-fulfillment-e2e.sh" "$@"
fi

export POSTGRES_PASSWORD=$(random_hex)
docker run -d --rm --name "$pg_container" -p 127.0.0.1::5432 -e POSTGRES_PASSWORD \
  -e POSTGRES_DB=monexus_test postgres:16-alpine -c fsync=off >/dev/null
docker run -d --rm --name "$redis_container" -p 127.0.0.1::6379 redis:7-alpine >/dev/null
export HTTP_E2E_DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$(docker port "$pg_container" 5432)/monexus_test"
export HTTP_E2E_REDIS_URL="redis://$(docker port "$redis_container" 6379)"
unset POSTGRES_PASSWORD
for attempt in {1..30}; do
  docker exec "$pg_container" pg_isready -q -U postgres -d monexus_test -h 127.0.0.1 && break
  sleep 1
done

read -r HTTP_E2E_API_PORT HTTP_E2E_WEB_PORT worker_port provider_port < <(node --input-type=module <<'JS'
import { createServer } from 'node:net'
const servers = Array.from({ length: 4 }, () => createServer())
const ports = await Promise.all(servers.map(server => new Promise(resolve => {
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})))
for (const server of servers) server.close()
process.stdout.write(ports.join(' ') + '\n')
JS
)
export HTTP_E2E_API_PORT HTTP_E2E_WEB_PORT
export DATABASE_URL="$HTTP_E2E_DATABASE_URL" DIRECT_URL="$HTTP_E2E_DATABASE_URL"
export REDIS_URL="$HTTP_E2E_REDIS_URL" REDIS_ENABLED=true REDIS_REQUIRED=true
export DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test COOKIE_SECURE=false API_RATE_LIMIT_MAX=3000 RECHARGE_MODE=disabled
export FRONTEND_ORIGIN="http://127.0.0.1:$HTTP_E2E_WEB_PORT"
export JWT_SECRET=$(random_hex) INTEGRATION_CREDENTIALS_ENC_KEY=$(random_hex)
export MFA_ENCRYPTION_KEY=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64"))')
export E2E_ADMIN_MFA_TOTP_SECRET=$(node -e 'const a="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";process.stdout.write(Array.from(require("node:crypto").randomBytes(32), b=>a[b&31]).join(""))')
export AUTO_PROVISION_ALLOW_INSECURE_TARGETS=true NOTIFICATION_EMAIL_ENABLED=false
export HTTP_E2E_PROVIDER_URL="http://127.0.0.1:$provider_port/fixture"
export HTTP_E2E_PROVIDER_SECRET=$(random_hex)
export HTTP_E2E_PROVIDER_FAULT="$tmpdir/provider-fault"

run_step() {
  local label=$1
  shift
  if "$@" >"$tmpdir/$label.log" 2>&1; then
    printf '[http-e2e] %s exited 0\n' "$label"
  else
    local status=$?
    printf '[http-e2e] %s exited %s\n' "$label" "$status" >&2
    return "$status"
  fi
}
run_step migrations npm --prefix server run db:migrate:deploy
run_step seed npm --prefix server run db:seed:force
run_step build npm --prefix server run build
docker exec "$pg_container" psql -U postgres -d monexus_test -q -v ON_ERROR_STOP=1 \
  -c 'UPDATE "User" SET "emailVerified" = now() WHERE email = '\''test@moyuan.net'\'';' >/dev/null

MONEXUS_HTTP_KEYS_JSON="{\"browser-key\":\"$HTTP_E2E_PROVIDER_SECRET\"}" \
  python3 examples/http-fulfillment-provider/provider.py --database "$tmpdir/provider.sqlite" \
  --provider-id http_browser --aud "$HTTP_E2E_PROVIDER_URL" --port "$provider_port" \
  --fault-file "$HTTP_E2E_PROVIDER_FAULT" >"$tmpdir/provider.log" 2>&1 &
provider_pid=$!
# The production poller intentionally stays stopped in NODE_ENV=test.
NODE_ENV=development PORT="$worker_port" PROCESS_ROLE=worker node server/dist/main.js >"$tmpdir/worker.log" 2>&1 &
worker_pid=$!
for attempt in {1..30}; do
  if grep -q '^READY$' "$tmpdir/provider.log" && grep -q 'fulfillment job engine started' "$tmpdir/worker.log"; then break; fi
  if ! kill -0 "$provider_pid" "$worker_pid" 2>/dev/null; then echo '[http-e2e] fixture startup failed' >&2; exit 1; fi
  sleep 1
done
grep -q '^READY$' "$tmpdir/provider.log"
grep -q 'fulfillment job engine started' "$tmpdir/worker.log"
curl -fsS "http://127.0.0.1:$worker_port/api/health" >/dev/null

npm run e2e -- --config playwright.http-fulfillment.config.ts --output "$tmpdir/results" "$@"
