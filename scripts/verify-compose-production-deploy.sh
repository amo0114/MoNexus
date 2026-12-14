#!/usr/bin/env bash
# Fast, side-effect-free contract check for the protected production deploy
# scripts and GitHub Actions workflow. Run this in CI; it never needs a VPS,
# Docker daemon, production environment file, or deployment credentials.

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

fail() {
  echo "[ERROR] $*" >&2
  exit 1
}

for script in \
  deploy/vps/monexus-compose-deploy \
  deploy/vps/monexus-compose-deploy-ssh-wrapper \
  deploy/vps/install-compose-production-deploy.sh \
  scripts/staging-compose.sh \
  scripts/rehearse-runtime-settings-staging.sh \
  scripts/notification-realtime-staging-host.sh \
  scripts/run-notification-realtime-staging-rehearsal.sh; do
  bash -n "${ROOT_DIR}/${script}"
done

node "${ROOT_DIR}/server/scripts/notification-realtime-staging-fixture.mjs" --self-test
node "${ROOT_DIR}/scripts/notification-realtime-staging-collector.mjs" --self-test
node --test "${ROOT_DIR}/scripts/staging-runtime-tools.test.mjs"

workflow="${ROOT_DIR}/.github/workflows/compose-production-deploy.yml"
[[ -f "$workflow" ]] || fail 'Compose production workflow is missing.'

if command -v ruby >/dev/null 2>&1; then
  ruby -e 'require "yaml"; YAML.load_file(ARGV.fetch(0))' "$workflow" >/dev/null
fi

for required_fragment in \
  'workflow_run:' \
  'COMPOSE_PRODUCTION_AUTO_DEPLOY_ENABLED' \
  'environment: production' \
  'required_reviewers' \
  'MANUAL_DRY_RUN: ${{ github.event.inputs.dry_run }}' \
  'StrictHostKeyChecking=yes' \
  'DEPLOY_SSH_KNOWN_HOSTS' \
  'deploy ${DEPLOY_COMMIT}'; do
  grep -Fq "$required_fragment" "$workflow" || fail "Workflow is missing required safeguard: ${required_fragment}"
done

monitoring_workflow="${ROOT_DIR}/.github/workflows/production-monitoring-rehearsal.yml"
[[ -f "$monitoring_workflow" ]] || fail 'Production monitoring rehearsal workflow is missing.'
if command -v ruby >/dev/null 2>&1; then
  ruby -e 'require "yaml"; YAML.load_file(ARGV.fetch(0))' "$monitoring_workflow" >/dev/null
fi
for required_fragment in \
  'environment: production' \
  'required_reviewers' \
  'REHEARSE_VALUE_POLICY_EMAIL_PRODUCTION' \
  'StrictHostKeyChecking=yes' \
  'DEPLOY_SSH_KNOWN_HOSTS' \
  'rehearse-alert ${ROUTING}'; do
  grep -Fq "$required_fragment" "$monitoring_workflow" || \
    fail "Monitoring rehearsal workflow is missing required safeguard: ${required_fragment}"
done

staging_workflow="${ROOT_DIR}/.github/workflows/staging-deploy.yml"
[[ -f "$staging_workflow" ]] || fail 'Staging Compose workflow is missing.'
if command -v ruby >/dev/null 2>&1; then
  ruby -e 'require "yaml"; YAML.load_file(ARGV.fetch(0))' "$staging_workflow" >/dev/null
fi
for required_fragment in \
  'realtime_rehearsal' \
  'REHEARSE_AND_ROLL_BACK' \
  'environment: staging' \
  'StrictHostKeyChecking=yes' \
  'run-notification-realtime-staging-rehearsal.sh' \
  'notification-realtime-staging-evidence-'; do
  grep -Fq "$required_fragment" "$staging_workflow" || \
    fail "Staging workflow is missing required rehearsal safeguard: ${required_fragment}"
done

for required_fragment in \
  "CONFIRMATION='monexus-staging-notification-realtime'" \
  "BASE_PATH='/opt/monexus-staging'" \
  "PROJECT_NAME='monexus-staging'" \
  "readonly STARTUP_MAX_ATTEMPTS='90'" \
  "readonly STARTUP_RETRY_DELAY_SECONDS='2'" \
  'NOTIFICATION_REALTIME_ENABLED false' \
  'frontend-build' \
  'read -r RT_STAGING_FIXTURE_PASSWORD' \
  'recover_run' \
  'manual_intervention_required=true' \
  'fixture-clean'; do
  grep -Fq "$required_fragment" "${ROOT_DIR}/scripts/notification-realtime-staging-host.sh" || \
    fail "Staging host script is missing required recovery boundary: ${required_fragment}"
done

restore_sequence_count="$(
  awk '
    function trim_indent(value) {
      sub(/^[[:space:]]+/, "", value)
      return value
    }
    trim_indent($0) == "compose_for \"$baseline_path\" \"$SOURCE_ENV_FILE\" up-backend" {
      if ((getline second) > 0 &&
          trim_indent(second) == "compose_for \"$baseline_path\" \"$SOURCE_ENV_FILE\" up-frontend" &&
          (getline third) > 0 &&
          trim_indent(third) == "wait_public_local \"$baseline_path\" \"$SOURCE_ENV_FILE\"") {
        count += 1
      }
    }
    END { print count + 0 }
  ' "${ROOT_DIR}/scripts/notification-realtime-staging-host.sh"
)"
[[ "$restore_sequence_count" == '2' ]] || \
  fail 'Staging runtime restore must recreate backend before frontend in finalize and recovery paths.'

fixture_script="${ROOT_DIR}/server/scripts/notification-realtime-staging-fixture.mjs"
if grep -Eq "jsonwebtoken|accessToken|token:[[:space:]]*sign" "$fixture_script"; then
  fail 'Staging fixture must not sign or emit an access token.'
fi
grep -Fq 'userId: fixture.merchantUser.id' "$fixture_script" || \
  fail 'Staging fixture must emit credential-free merchant identity metadata.'
for required_fragment in \
  "RT_STAGING_COLLECTOR_MODE=token" \
  "RT_STAGING_TOKEN_FILE" \
  "recovery-runner.txt"; do
  grep -Fq "$required_fragment" "${ROOT_DIR}/scripts/run-notification-realtime-staging-rehearsal.sh" || \
    fail "Staging runner is missing private credential/recovery safeguard: ${required_fragment}"
done
grep -Fq 'failure_stage=' "${ROOT_DIR}/scripts/notification-realtime-staging-collector.mjs" || \
  fail 'Staging collector must write aggregate FAIL evidence on incomplete latency runs.'

grep -Fq 'flush_interval -1' "${ROOT_DIR}/deploy/staging/Caddyfile" || \
  fail 'Staging Caddy site must force immediate SSE flushing.'
grep -Fq 'API_RATE_LIMIT_MAX: ${API_RATE_LIMIT_MAX:-1500}' "${ROOT_DIR}/docker-compose.prod.yml" || \
  fail 'Compose must explicitly map the API rate-limit configuration.'
grep -Fq 'TRUST_PROXY: ${TRUST_PROXY:-1}' "${ROOT_DIR}/docker-compose.prod.yml" || \
  fail 'Compose must map TRUST_PROXY as a hop count.'
grep -Fq 'DEPLOY_TOPOLOGY: ${DEPLOY_TOPOLOGY:-nginx}' "${ROOT_DIR}/docker-compose.prod.yml" || \
  fail 'Compose must map DEPLOY_TOPOLOGY.'
for required_fragment in \
  'PAYMENT_EVENT_ENCRYPTION_KEY: ${PAYMENT_EVENT_ENCRYPTION_KEY:-}' \
  'PAYMENT_WEBHOOK_PUBLIC_BASE_URL: ${PAYMENT_WEBHOOK_PUBLIC_BASE_URL:-}' \
  'VMQFOX_MODE: ${VMQFOX_MODE:-disabled}' \
  'VMQFOX_BASE_URL: ${VMQFOX_BASE_URL:-}' \
  'VMQFOX_ACCOUNT_KEY: ${VMQFOX_ACCOUNT_KEY:-vmqfox-primary}' \
  'VMQFOX_MERCHANT_KEY: ${VMQFOX_MERCHANT_KEY:-}' \
  'VMQFOX_MAX_AMOUNT_MINOR: ${VMQFOX_MAX_AMOUNT_MINOR:-100000}' \
  'VMQFOX_REQUEST_TIMEOUT_MS: ${VMQFOX_REQUEST_TIMEOUT_MS:-5000}' \
  'VMQFOX_PROTOCOL_VERSION: ${VMQFOX_PROTOCOL_VERSION:-2}'; do
  grep -Fq "$required_fragment" "${ROOT_DIR}/docker-compose.prod.yml" || \
    fail "Compose is missing required VMQFox production environment mapping: ${required_fragment%%:*}"
done
for required_fragment in \
  'profiles: [production-monitoring]' \
  'image: prom/alertmanager:v0.30.0@sha256:abb750ac7b63116761c16dd481ae92496fbe04721686c0920f0fa4d0728cd4a6' \
  'image: prom/prometheus:v3.5.0@sha256:63805ebb8d2b3920190daf1cb14a60871b16fd38bed42b857a3182bc621f4996' \
  'container_name: monexus-prometheus-prod' \
  'container_name: monexus-alertmanager-prod' \
  '/opt/monexus-monitoring/config/alertmanager.yml:/etc/alertmanager/alertmanager.yml:ro' \
  'file: /opt/monexus-monitoring/secrets/metrics_token' \
  'file: /opt/monexus-monitoring/secrets/smtp_password' \
  'no-new-privileges:true'; do
  grep -Fq "$required_fragment" "${ROOT_DIR}/docker-compose.prod.yml" || \
    fail "Compose is missing required private monitoring safeguard: ${required_fragment}"
done
if awk '
  /^  (prometheus|alertmanager):$/ { in_monitoring = 1; next }
  in_monitoring && /^  [A-Za-z0-9_-]+:$/ { in_monitoring = 0 }
  in_monitoring && /^[[:space:]]+ports:/ { found = 1 }
  END { exit found ? 0 : 1 }
' "${ROOT_DIR}/docker-compose.prod.yml"; then
  fail 'Prometheus and Alertmanager must not publish host ports.'
fi

# api/worker split: same environment, explicit roles, worker never reachable
# from the host (nginx routes users to server only).
for required_fragment in \
  'environment: &server-env' \
  '<<: *server-env' \
  'container_name: monexus-server-worker-prod' \
  'PROCESS_ROLE: api' \
  'PROCESS_ROLE: worker'; do
  grep -Fq "$required_fragment" "${ROOT_DIR}/docker-compose.prod.yml" || \
    fail "Compose is missing the api/worker split contract: ${required_fragment}"
done
if awk '
  /^  server-worker:$/ { in_worker = 1; next }
  in_worker && /^  [A-Za-z0-9_-]+:$/ { in_worker = 0 }
  in_worker && /^[[:space:]]+ports:/ { found = 1 }
  END { exit found ? 0 : 1 }
' "${ROOT_DIR}/docker-compose.prod.yml"; then
  fail 'server-worker must not publish host ports.'
fi

prometheus_config="${ROOT_DIR}/deploy/monitoring/prometheus.yml"
[[ -f "$prometheus_config" ]] || fail 'Prometheus production configuration is missing.'
for required_fragment in \
  'bearer_token_file: /run/secrets/metrics_token' \
  'server:3000' \
  'server-worker:3000' \
  'alertmanager:9093' \
  '/etc/prometheus/rules/*.rules.yml'; do
  grep -Fq "$required_fragment" "$prometheus_config" || \
    fail "Prometheus configuration is missing required private scrape contract: ${required_fragment}"
done

entrypoint="${ROOT_DIR}/deploy/vps/monexus-compose-deploy"
# Every reviewed rule file must be mounted at runtime and validated by the
# deployment preflight; an unmounted file silently never alerts.
rule_files=("${ROOT_DIR}"/docs/operations/*.rules.yml)
[[ -f "${rule_files[0]}" ]] || fail 'No Prometheus rule files found under docs/operations.'
for rule_file in "${rule_files[@]}"; do
  rule_name="$(basename "$rule_file")"
  grep -Fq "./docs/operations/${rule_name}:/etc/prometheus/rules/${rule_name}:ro" "${ROOT_DIR}/docker-compose.prod.yml" || \
    fail "Compose Prometheus does not mount rule file: docs/operations/${rule_name}"
  grep -Fq "\${release_path}/docs/operations/${rule_name}:/etc/prometheus/rules/${rule_name}:ro" "$entrypoint" || \
    fail "Deployment preflight does not validate rule file: docs/operations/${rule_name}"
done

for required_fragment in \
  "readonly VPS_PROXY_OVERLAY_KEY='MONEXUS_USE_VPS_PROXY_OVERLAY'" \
  'if use_vps_proxy_overlay; then' \
  "notice 'Using the base Compose port mapping; existing direct WEB_PORT exposure is preserved.'" \
  '[[ -f "${release_path}/scripts/check-prod-env.sh" ]] ||' \
  'bash "${release_path}/scripts/check-prod-env.sh" --mode production --env-file "$ENV_FILE"' \
  'compose+=(--profile selfhost-storage --profile production-monitoring)' \
  'prepare_monitoring_runtime' \
  'validate_monitoring_runtime "$release_path"' \
  'docs/operations/payment-alerts.rules.yml:/etc/prometheus/rules/payment-alerts.rules.yml:ro' \
  "readonly ALERTMANAGER_IMAGE='prom/alertmanager:v0.30.0@sha256:abb750ac7b63116761c16dd481ae92496fbe04721686c0920f0fa4d0728cd4a6'" \
  "readonly PROMETHEUS_IMAGE='prom/prometheus:v3.5.0@sha256:63805ebb8d2b3920190daf1cb14a60871b16fd38bed42b857a3182bc621f4996'" \
  'smtp_auth_password_file: /run/secrets/alertmanager_smtp_password' \
  'MoNexusPaidRechargeNotCredited' \
  'MoNexusSimulatorConfiguredOnProductionDeploy' \
  'up -d --no-deps --force-recreate server-worker' \
  'Release has no server-worker; removing the previous worker container.' \
  'wait_for_healthy monexus-server-worker-prod' \
  'assert_running_target monexus-server-worker-prod' \
  'assert_monitoring_contract' \
  'run_alert_rehearsal' \
  "readonly AUTH_NETWORK_SECRET_DIR='/opt/monexus-auth-network/secrets'" \
  'assert_auth_network_secret_permissions' \
  'docker-compose.auth-network.yml' \
  'docker-compose.auth-network-geo.yml'; do
  grep -Fq "$required_fragment" "$entrypoint" || \
    fail "Deployment entry point is missing a required deployment safeguard: ${required_fragment}"
done

if command -v ruby >/dev/null 2>&1; then
  ruby -e '
    require "yaml"
    root = ARGV.fetch(0)

    load_yaml = lambda do |file_path|
      content = File.read(file_path)
      begin
        YAML.safe_load(content, aliases: true)
      rescue ArgumentError
        YAML.load(content)
      end
    end

    expected_overlays = {
      "docker-compose.auth-network.yml" => {
        secret_key: "monexus-auth-network-key-v1",
        target: "monexus_auth_network_key_v1",
        host_file: "/opt/monexus-auth-network/secrets/monexus_auth_network_key_v1",
      },
      "docker-compose.auth-network-geo.yml" => {
        secret_key: "monexus-auth-network-trusted-edge-geo",
        target: "monexus_auth_network_trusted_edge_geo",
        host_file: "/opt/monexus-auth-network/secrets/monexus_auth_network_trusted_edge_geo",
      },
    }

    expected_overlays.each do |filename, spec|
      path = File.join(root, filename)
      abort("Optional Compose overlay is missing: #{filename}") unless File.file?(path)
      doc = load_yaml.call(path)
      services = doc["services"]
      abort("#{filename}: services must strictly equal [\"server\"], got #{services.is_a?(Hash) ? services.keys.inspect : services.inspect}") unless services.is_a?(Hash) && services.keys == ["server"]
      server_secrets = services.fetch("server")["secrets"]
      expected_mount = [{ "source" => spec[:secret_key], "target" => spec[:target] }]
      abort("#{filename}: server.secrets mismatch: #{server_secrets.inspect}") unless server_secrets == expected_mount
      top_secrets = doc["secrets"]
      expected_top = { spec[:secret_key] => { "file" => spec[:host_file] } }
      abort("#{filename}: top-level secrets mismatch: #{top_secrets.inspect}") unless top_secrets == expected_top
    end

    prod_doc = load_yaml.call(File.join(root, "docker-compose.prod.yml"))
    prod_services = prod_doc.fetch("services")
    parse_seconds = lambda do |val|
      m = /\A(\d+)s\z/.match(val.to_s)
      abort("stop_grace_period must be an integer seconds value (got #{val.inspect})") unless m
      m[1].to_i
    end
    api_grace = parse_seconds.call(prod_services.fetch("server")["stop_grace_period"])
    worker_grace = parse_seconds.call(prod_services.fetch("server-worker")["stop_grace_period"])
    abort("server stop_grace_period must be >= 15s (got #{api_grace}s)") unless api_grace >= 15
    abort("server-worker stop_grace_period must be >= 25s (got #{worker_grace}s)") unless worker_grace >= 25
  ' "$ROOT_DIR"
elif command -v python3 >/dev/null 2>&1; then
  python3 - "$ROOT_DIR" <<'PY'
import os, re, sys, yaml

root = sys.argv[1]
expected_overlays = {
    "docker-compose.auth-network.yml": {
        "secret_key": "monexus-auth-network-key-v1",
        "target": "monexus_auth_network_key_v1",
        "host_file": "/opt/monexus-auth-network/secrets/monexus_auth_network_key_v1",
    },
    "docker-compose.auth-network-geo.yml": {
        "secret_key": "monexus-auth-network-trusted-edge-geo",
        "target": "monexus_auth_network_trusted_edge_geo",
        "host_file": "/opt/monexus-auth-network/secrets/monexus_auth_network_trusted_edge_geo",
    },
}

for filename, spec in expected_overlays.items():
    path = os.path.join(root, filename)
    if not os.path.isfile(path):
        sys.exit(f"Optional Compose overlay is missing: {filename}")
    with open(path, "r", encoding="utf-8") as fh:
        doc = yaml.safe_load(fh)
    services = doc.get("services")
    if not isinstance(services, dict) or list(services.keys()) != ["server"]:
        sys.exit(f"{filename}: services must strictly equal ['server'], got {services!r}")
    expected_mount = [{"source": spec["secret_key"], "target": spec["target"]}]
    if services["server"].get("secrets") != expected_mount:
        sys.exit(f"{filename}: server.secrets mismatch: {services['server'].get('secrets')!r}")
    expected_top = {spec["secret_key"]: {"file": spec["host_file"]}}
    if doc.get("secrets") != expected_top:
        sys.exit(f"{filename}: top-level secrets mismatch: {doc.get('secrets')!r}")

with open(os.path.join(root, "docker-compose.prod.yml"), "r", encoding="utf-8") as fh:
    prod_services = yaml.safe_load(fh)["services"]

def parse_seconds(val):
    m = re.fullmatch(r"(\d+)s", str(val or ""))
    if not m:
        sys.exit(f"stop_grace_period must be an integer seconds value (got {val!r})")
    return int(m.group(1))

if parse_seconds(prod_services["server"].get("stop_grace_period")) < 15:
    sys.exit("server stop_grace_period must be >= 15s")
if parse_seconds(prod_services["server-worker"].get("stop_grace_period")) < 25:
    sys.exit("server-worker stop_grace_period must be >= 25s")
PY
else
  fail 'Either ruby or python3 with PyYAML is required to validate Compose overlays.'
fi

# Behavioral contract test for assert_auth_network_secret_permissions from monexus-compose-deploy.
auth_perm_fn="$(awk '/^assert_auth_network_secret_permissions\(\) \{/,/^\}/' "$entrypoint")"
[[ -n "$auth_perm_fn" ]] || fail 'Could not extract assert_auth_network_secret_permissions from monexus-compose-deploy.'

perm_tmp="$(mktemp -d)"
trap 'rm -rf "$perm_tmp"' EXIT
mkdir -p "${perm_tmp}/real_dir"
printf 'a%.0s' {1..64} > "${perm_tmp}/real_dir/secret"
: > "${perm_tmp}/real_dir/empty"
ln -s "${perm_tmp}/real_dir" "${perm_tmp}/link_dir"
ln -s "${perm_tmp}/real_dir/secret" "${perm_tmp}/real_dir/link_file"

run_perm_case() {
  local expected="$1"
  local test_dir="$2"
  local test_file="$3"
  local fake_dir_meta="$4"
  local fake_file_meta="$5"
  local label="$6"
  local rc=0

  bash -Eeuo pipefail -c '
    fail() { echo "$*" >&2; exit 1; }
    AUTH_NETWORK_SECRET_DIR="$1"
    FAKE_DIR_META="$2"
    FAKE_FILE_META="$3"
    stat() {
      local target="${@: -1}"
      if [[ "$target" == "$AUTH_NETWORK_SECRET_DIR" ]]; then
        printf "%s\n" "$FAKE_DIR_META"
      else
        printf "%s\n" "$FAKE_FILE_META"
      fi
    }
    '"$auth_perm_fn"'
    assert_auth_network_secret_permissions "$4"
  ' _ "$test_dir" "$fake_dir_meta" "$fake_file_meta" "$test_file" >/dev/null 2>&1 || rc=$?

  if [[ "$expected" == 'pass' && "$rc" != '0' ]]; then
    fail "assert_auth_network_secret_permissions unexpectedly rejected valid case: ${label}"
  fi
  if [[ "$expected" == 'fail' && "$rc" == '0' ]]; then
    fail "assert_auth_network_secret_permissions unexpectedly accepted invalid case: ${label}"
  fi
}

run_perm_case pass "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '0:0:700'    '0:0:444'       'root:root 0700 dir + root:root 0444 file'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '0:0:700'    '0:0:400'       'root 0400 unreadable by container app'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '0:0:700'    '33333:33333:0' 'non-root 0000 unreadable'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '0:0:700'    '33333:33333:400' 'non-root 0400 exclusive read'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '0:0:700'    '0:0:644'       'owner-writable 0644 file'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '0:0:700'    '0:0:666'       'world-writable 0666 file'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '0:0:700'    '0:1000:444'    'non-root group on secret file'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '0:0:755'    '0:0:444'       'world-traversable 0755 dir'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/secret" '1000:0:700' '0:0:444'       'non-root dir owner'
run_perm_case fail "${perm_tmp}/link_dir" "${perm_tmp}/real_dir/secret" '0:0:700'    '0:0:444'       'symlink dir'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/link_file" '0:0:700' '0:0:444'       'symlink file'
run_perm_case fail "${perm_tmp}/real_dir" "${perm_tmp}/real_dir/empty"  '0:0:700'    '0:0:444'       'empty file'

grep -Fq 'exec node dist/main.js' "${ROOT_DIR}/server/Dockerfile" || \
  fail 'server/Dockerfile must exec node so tini forwards SIGTERM for graceful shutdown.'
grep -Fq 'exec node dist/main.js' "${ROOT_DIR}/docker-compose.prod.yml" || \
  fail 'docker-compose.prod.yml server-worker must exec node for graceful shutdown.'

installer="${ROOT_DIR}/deploy/vps/install-compose-production-deploy.sh"
for required_fragment in \
  'install -d -m 0710 -o root -g "$DEPLOY_USER" "${DEPLOY_HOME}/.ssh"' \
  'chown root:"$DEPLOY_USER" "$authorized_keys_temp"' \
  'chmod 0640 "$authorized_keys_temp"'; do
  grep -Fq "$required_fragment" "$installer" || \
    fail "Deployment installer is missing the SSH authorized_keys read-only access contract: ${required_fragment}"
done

wrapper="${ROOT_DIR}/deploy/vps/monexus-compose-deploy-ssh-wrapper"
for forbidden_command in \
  'shell' \
  'deploy abcdef' \
  'deploy 0123456789012345678901234567890123456789 extra' \
  'rehearse-alert invalid' \
  'rehearse-alert value-policy-p0 extra'; do
  if SSH_ORIGINAL_COMMAND="$forbidden_command" "$wrapper" >/dev/null 2>&1; then
    fail "Forced-command wrapper accepted an invalid command: ${forbidden_command}"
  fi
done

echo '[PASS] Compose production deployment contract is syntactically valid and retains its core safeguards.'
