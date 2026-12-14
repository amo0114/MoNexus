# Production Secrets Management

Business SMTP settings use the optional external `MAIL_CREDENTIALS_ENC_KEY`
(32 random bytes as 64 hex characters); `MAIL_CREDENTIALS_ENC_KEY_PREVIOUS`
supports decrypting retained snapshots during rotation. Keep both in the host
secret store and in recovery escrow, outside the database backup. They are
never returned by the admin API. See [runtime settings](./runtime-settings.md)
for activation, rollback and key retention. Alertmanager continues to use the
host `SMTP_*` settings independently.

Shortlink, FakaBridge/Xboard and payment credentials use the independent external
`INTEGRATION_CREDENTIALS_ENC_KEY` (32 random bytes as 64 hex characters), with
`INTEGRATION_CREDENTIALS_ENC_KEY_PREVIOUS` retained during rotation. Keep these
roots separate from SMTP, storage, AI and payment-event encryption material.
Every API instance must receive the same environment-specific key pair. Database
backups contain encrypted drafts and all retained revisions, including inactive
payment accounts and historical fulfillment targets; they do not contain roots.
Escrow the corresponding root versions separately and rehearse restoring both.
Rewrap every service's drafts and all historical revisions before removing the
previous root; see [rotation and recovery](./runtime-settings.md#集成根密钥轮换与恢复).
Legacy payment records with no credential revision still require the original
environment adapter credentials until their historical processing window ends.

Review date: 2026-09-02. Scope: M5 production and staging secret inventory for frontend, backend, PostgreSQL, JWT, MFA, registration-abuse protection, Redis, same-origin ALTCHA (default) with optional Turnstile adapter, Sentry, SMTP, S3-compatible storage, metrics, backup, deploy, and alert routing. No secret values belong in this repository.

## Default Approach

Use GitHub Actions Environments named `staging` and `production`.

GitHub environment secrets are only available to jobs that declare the matching environment, and jobs must pass configured environment protection rules before those secrets can be read. GitHub also supports repository, organization, and environment-level secrets. Sources: [Managing environments for deployment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) and [Using secrets in GitHub Actions](https://docs.github.com/en/actions/how-tos/security-for-github-actions/security-guides/using-secrets-in-github-actions).

### Environment Policy

| Environment | Required reviewers | Deployment branches/tags | Secret owner | Intended use |
| --- | --- | --- | --- | --- |
| `staging` | 0 required; optional reviewer from Ops when testing production-like credentials | `master`, `integration/m5-rc`, `ops/m5-*`, release tags | Ops lead | Dry-runs, staging deploys, alert-rule tests, smoke before production |
| `production` | At least 1 required reviewer from repo admins or Ops; disallow self-review where GitHub plan supports it | `master` and signed release tags only | Ops lead with Security backup | Production deploy, production backup, production alert routing |

Use **environment secrets** for credential material and **environment variables** for public or non-sensitive configuration. Frontend Vite values are embedded into static assets at build time, so `VITE_API_URL` and `VITE_SENTRY_DSN` must be treated as public environment variables, not secrets.

## Inventory

| Name | Type | Environments | Owner | Purpose | Set in GitHub | Consumed by |
| --- | --- | --- | --- | --- | --- | --- |
| `VITE_API_URL` | Environment variable | `staging`, `production` | Frontend/Ops | Browser-facing API origin used during Vite build | Environment variables | `.github/workflows/cd.yml`; A1/A5 deploy workflow build job |
| `VITE_SENTRY_DSN` | Environment variable | `staging`, `production` | Observability | Public frontend Sentry or GlitchTip DSN baked into Vite build | Environment variables | `.github/workflows/cd.yml`; frontend bundle |
| `FRONTEND_ORIGIN` | Environment variable | `staging`, `production` | Backend/Ops | CORS origin and email-link fallback | Environment variables or deploy host env | backend runtime |
| `APP_BASE_URL` | Environment variable | `staging`, `production` | Backend/Ops | Public URL used in transactional email links when different from `FRONTEND_ORIGIN` | Environment variables or deploy host env | backend runtime |
| `DATABASE_URL` | Secret | `staging`, `production` | DBA/Ops | Backend Prisma connection string for app runtime and migrations | Environment secrets | backend runtime; A1/A5 deploy migration step |
| `POSTGRES_USER` | Secret | `staging`, `production` | DBA/Ops | PostgreSQL app role for self-hosted compose targets | Environment secrets | `docker-compose.prod.yml`; host provisioning |
| `POSTGRES_PASSWORD` | Secret | `staging`, `production` | DBA/Ops | PostgreSQL app role credential | Environment secrets | `docker-compose.prod.yml`; host provisioning |
| `POSTGRES_DB` | Environment variable | `staging`, `production` | DBA/Ops | PostgreSQL database name | Environment variables | `docker-compose.prod.yml`; host provisioning |
| `JWT_SECRET` | Secret | `staging`, `production` | Backend/Ops | Access-token signing material; rotate with forced refresh-token revocation plan | Environment secrets | backend runtime |
| `MFA_ENCRYPTION_KEY` | Secret | `staging`, `production` | Security/Ops (primary), Backend lead (backup) | Canonical standard-base64 encoding of exactly 32 random bytes; AES-256-GCM key for administrator TOTP seeds | Environment secrets plus an access-controlled recovery escrow; every API instance in one environment receives the same value | backend runtime; `scripts/check-prod-env.sh` preflight |
| `ABUSE_PROTECTION_MODE` | Environment variable | `staging`, `production` | Security/Ops | Must be `enforce`; public registration and user mail fail closed when the protection dependency is unavailable | Environment variables / host env | backend runtime; `scripts/check-prod-env.sh` preflight |
| `ABUSE_HASH_KEY` | Secret | `staging`, `production` | Security/Ops (primary), Backend lead (backup) | Independent canonical standard-base64 encoding of exactly 32 random bytes; HMACs IP/email identifiers for Redis keys and controlled audit details | Environment secrets; every API instance in one environment receives the same value | backend runtime; `scripts/check-prod-env.sh` preflight |
| `HUMAN_VERIFICATION_PROVIDER` | Environment variable | `staging`, `production` | Security/Ops | Production must be `altcha` (default) or `turnstile`. `off` is not allowed in production/enforce | Environment variables / host env | backend runtime; `scripts/check-prod-env.sh` preflight |
| `ALTCHA_HMAC_KEY` | Secret | `staging`, `production` | Security/Ops (primary), Backend lead (backup) | Independent canonical standard-base64 encoding of exactly 32 random bytes used to sign same-origin ALTCHA challenges. Must not reuse `JWT_SECRET`, `MFA_ENCRYPTION_KEY`, or `ABUSE_HASH_KEY`. Required when `HUMAN_VERIFICATION_PROVIDER=altcha` | Environment secrets; every API instance in one environment receives the same value | backend runtime; `scripts/check-prod-env.sh` preflight |
| `TURNSTILE_SITE_KEY` | Environment variable | `staging`, `production` (optional adapter) | Security/Ops | Public Cloudflare Turnstile site key; required only when `HUMAN_VERIFICATION_PROVIDER=turnstile`. May appear only in the safe registration-status challenge DTO | Environment variables / host env | backend runtime, public login page response |
| `TURNSTILE_SECRET_KEY` | Secret | `staging`, `production` (optional adapter) | Security/Ops | Server-only Cloudflare siteverify credential; required only when the Turnstile adapter is selected. Never sent to browser, logs, audit, metrics, or tickets | Environment secrets | backend runtime; `scripts/check-prod-env.sh` preflight |
| `TURNSTILE_ALLOWED_HOSTNAMES` | Environment variable | `staging`, `production` (optional adapter) | Security/Ops | Comma-separated exact public hostnames; required only when the Turnstile adapter is selected. No scheme, path, port, wildcard, or URL | Environment variables / host env | backend runtime; `scripts/check-prod-env.sh` preflight |
| `REDIS_ENABLED` / `REDIS_REQUIRED` | Environment variable | `staging`, `production` | Backend/Ops | Both must be `true` in enforce mode; prevents protection from silently falling back to process memory | Environment variables / host env | backend runtime; `scripts/check-prod-env.sh` preflight |
| `REDIS_URL` | Environment variable / Secret | `staging`, `production` | Backend/Ops | Redis endpoint; treat it as a secret when it embeds credentials or exposes private topology | Environment secret or host env | backend runtime |
| `REDIS_PASSWORD` | Secret | `staging`, `production` | Backend/Ops | Redis authentication credential for self-hosted or managed Redis | Environment secrets | backend runtime; `docker-compose.prod.yml` |
| `COOKIE_SECURE` | Environment variable | `staging`, `production` | Backend/Ops | Enables Secure cookie flag in HTTPS environments | Environment variables | backend runtime |
| `USER_STATUS_CACHE_TTL_SEC` | Environment variable | `staging`, `production` | Backend/Ops | In-memory status-cache TTL | Environment variables | backend runtime |
| `SENTRY_DSN` | Secret | `staging`, `production` | Observability | Backend Sentry or GlitchTip DSN | Environment secrets | backend runtime |
| `SENTRY_AUTH_TOKEN` | Secret | `staging`, `production` | Observability | Optional API credential for A3 alert-rule automation; not needed for runtime event ingestion | Environment secrets | A3 alert configuration workflow or manual script |
| `SENTRY_ORG` | Environment variable | `staging`, `production` | Observability | Sentry organization slug for alert-rule automation | Environment variables | A3 alert configuration workflow or manual script |
| `SENTRY_PROJECT_FRONTEND` | Environment variable | `staging`, `production` | Observability | Frontend Sentry project slug | Environment variables | A3 alert configuration workflow or manual script |
| `SENTRY_PROJECT_BACKEND` | Environment variable | `staging`, `production` | Observability | Backend Sentry project slug | Environment variables | A3 alert configuration workflow or manual script |
| `SMTP_HOST` | Environment variable | `staging`, `production` | Backend/Ops | SMTP relay host | Environment variables | backend runtime |
| `SMTP_PORT` | Environment variable | `staging`, `production` | Backend/Ops | SMTP relay port | Environment variables | backend runtime |
| `SMTP_SECURE` | Environment variable | `staging`, `production` | Backend/Ops | Nodemailer TLS mode | Environment variables | backend runtime |
| `SMTP_USER` | Secret | `staging`, `production` | Backend/Ops | SMTP auth user when relay requires auth | Environment secrets | backend runtime |
| `SMTP_PASS` | Secret | `staging`, `production` | Backend/Ops | SMTP auth password or provider token | Environment secrets | backend runtime |
| `SMTP_FROM` | Environment variable | `staging`, `production` | Backend/Ops | Verified sender address | Environment variables | backend runtime |
| `MAIL_CREDENTIALS_ENC_KEY` / `MAIL_CREDENTIALS_ENC_KEY_PREVIOUS` | Secret | `staging`, `production` | Security/Ops | Independent 64-hex AES-256-GCM root and optional previous root for business SMTP snapshots | Host secret store plus separate recovery escrow | backend runtime; admin SMTP settings |
| `/run/secrets/monexus_auth_network_key_v1` | Read-only secret file | `staging`, `production` (optional opt-in) | Security/Ops | Independent 32-byte AES-256-GCM key (64 hex, 44-char canonical base64, or JSON keyring `{ activeKeyVersion, keys }`) for short-lived 30-day `AuthNetworkSnapshot` records. Must never reuse JWT, MFA, abuse, payment, mail, or storage keys. Absent file keeps raw capture disabled without breaking auth. | Host read-only secret mount (`root:root 0444` inside a `root:root 0700` host directory, readable by container non-root `app` user) on API instances only; never in `server-worker`, database backups, or `.env.example` | backend runtime (`config.authNetwork`) |
| `/run/secrets/monexus_auth_network_trusted_edge_geo` | Read-only runtime toggle file | `staging`, `production` (optional opt-in) | Security/Ops | Contains `true` only after verifying Cloudflare Managed Transform (`Add visitor location headers`) + Request Header Modification rule overriding `X-Visitor-ASN`, `DEPLOY_TOPOLOGY=cloudflare_openresty_nginx`, `TRUST_PROXY=2`, and OpenResty stripping untrusted client geo headers. Absent or non-`true` forces `NullGeoProvider` (`geo/ASN = null`). | Host read-only mount (`root:root 0444` inside the `root:root 0700` host directory) on API instances only alongside edge proxy deployment | backend runtime (`config.authNetwork`) |
| `INTEGRATION_CREDENTIALS_ENC_KEY` / `INTEGRATION_CREDENTIALS_ENC_KEY_PREVIOUS` | Secret | `staging`, `production` | Security/Ops | Independent 64-hex AES-256-GCM root and optional previous root for shortlink, fulfillment and payment revisions | Host secret store plus separate recovery escrow; all API instances | backend runtime; admin integration settings |
| `STORAGE_ENDPOINT` | Environment variable | `staging`, `production` | Storage/Ops | S3, R2, OSS, Backblaze, or MinIO endpoint | Environment variables | backend runtime; `docker-compose.prod.yml` |
| `STORAGE_REGION` | Environment variable | `staging`, `production` | Storage/Ops | SDK signing region | Environment variables | backend runtime; `docker-compose.prod.yml` |
| `STORAGE_BUCKET` | Environment variable | `staging`, `production` | Storage/Ops | Product image bucket | Environment variables | backend runtime; `docker-compose.prod.yml` |
| `STORAGE_ACCESS_KEY` | Secret | `staging`, `production` | Storage/Ops | Object-storage access credential | Environment secrets | backend runtime; `docker-compose.prod.yml` |
| `STORAGE_SECRET_KEY` | Secret | `staging`, `production` | Storage/Ops | Object-storage secret credential | Environment secrets | backend runtime; `docker-compose.prod.yml` |
| `STORAGE_PUBLIC_URL_BASE` | Environment variable | `staging`, `production` | Storage/Ops | Public CDN or bucket URL prefix rendered to clients | Environment variables | backend runtime |
| `STORAGE_FORCE_PATH_STYLE` | Environment variable | `staging`, `production` | Storage/Ops | S3 client path-style setting | Environment variables | backend runtime |
| `STORAGE_UI_CONFIG_ENABLED` | Environment variable | `staging`, `production` | Storage/Ops | When `false`, admin storage console is read-only | Environment variables | backend runtime (SPEC-STORAGE-001) |
| `STORAGE_CONFIG_SOURCE` | Environment variable | `staging`, `production` | Storage/Ops | `database` allows active provider overlay; `env` forces bootstrap only (circuit breaker) | Environment variables | backend runtime (SPEC-STORAGE-001) |
| `STORAGE_CREDENTIALS_ENC_KEY` | Secret | `staging`, `production` | Storage/Ops (primary), Security backup | 64 hex chars (32 bytes) AES-256-GCM key for cloud storage AK/SK at rest; never reuse webhook key material | Environment secrets | backend runtime (SPEC-STORAGE-001) |
| `STORAGE_CREDENTIALS_ENC_KEY_VERSION` | Environment variable | `staging`, `production` | Storage/Ops | Positive integer key version embedded in ciphertext prefix | Environment variables | backend runtime |
| `STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS` | Secret | `staging`, `production` | Storage/Ops | Optional previous 32-byte hex key during rotation; decrypts old `v{n}` ciphertext | Environment secrets | backend runtime (SPEC-STORAGE-001) |
| `STORAGE_CREDENTIALS_ENC_KEY_PREVIOUS_VERSION` | Environment variable | `staging`, `production` | Storage/Ops | Version `n` that `PREVIOUS` decrypts; required when PREVIOUS is set | Environment variables | backend runtime |
| `STORAGE_ENDPOINT_ALLOWLIST` | Environment variable | `staging`, `production` | Storage/Ops | Comma-separated hosts: single-label = exact match only (e.g. `minio`); multi-label = exact or subdomain suffix (e.g. `minio.internal`). Never bare TLDs (`com`) | Environment variables | backend runtime |
| `METRICS_TOKEN` | Secret | `staging`, `production` | Observability | Bearer token for `/api/metrics` | Environment secrets | backend runtime; Prometheus scrape config |
| `BACKUP_DATABASE_URL` | Secret | `production` | DBA/Ops | Read-only database URL for manual `pg_dump` when using the GitHub/url backup source | Repository secret | `.github/workflows/backup.yml` |
| `BACKUP_AGE_RECIPIENT` | Environment variable / repository secret | `production` | DBA/Ops | Public `age1...` recipient used to encrypt database backup artifacts | Host backup env; GitHub Actions secret | `scripts/backup.sh`; `.github/workflows/backup.yml` |
| `RESTORE_TARGET_URL` | Secret | `staging` | DBA/Ops | Staging-only restore target for backup restore rehearsals | Environment secrets | manual restore commands / future rollback workflow |
| `DEPLOY_SSH_HOST` | Secret | `production` | Ops | Compose VPS endpoint | Production environment secret | `compose-production-deploy.yml` |
| `DEPLOY_SSH_USER` | Secret | `production` | Ops | Forced-command `monexus-deploy` user | Production environment secret | `compose-production-deploy.yml` |
| `DEPLOY_SSH_PRIVATE_KEY` | Secret | `production` | Ops | Dedicated ED25519 private key for the forced-command deploy identity | Production environment secret | `compose-production-deploy.yml` |
| `DEPLOY_SSH_KNOWN_HOSTS` | Secret | `production` | Ops | Trusted pinned host-key line; CI must not TOFU with ssh-keyscan | Production environment secret | `compose-production-deploy.yml` |
| `DEPLOY_SSH_PORT` | Environment variable | `production` | Ops | SSH port when not `22` | Production environment variable | `compose-production-deploy.yml` |
| `STAGING_SSH_HOST` | Secret | `staging` | Ops | Dedicated staging-host endpoint | Staging environment secret | `staging-deploy.yml` only |
| `STAGING_SSH_USER` | Secret | `staging` | Ops | Non-root `monexus-deploy` account | Staging environment secret | `staging-deploy.yml` only |
| `STAGING_SSH_PRIVATE_KEY` | Secret | `staging` | Ops | Deploy key dedicated to the staging workflow | Staging environment secret | `staging-deploy.yml` only |
| `STAGING_SSH_PORT` | Secret | `staging` | Ops | SSH port for the dedicated staging host | Staging environment secret | `staging-deploy.yml` only |
| `STAGING_SSH_KNOWN_HOSTS` | Secret | `staging` | Ops | Pinned SSH host-key line; prevents CI trust-on-first-use | Staging environment secret | `staging-deploy.yml` only |
| `DEPLOY_BASE_PATH` | Environment variable | `staging`, `production` | Ops | Legacy artifact base release directory | Environment variables | legacy `deploy.yml` only |
| `PRODUCTION_HEALTHCHECK_URL` | Environment variable | `production` | Ops | HTTPS public post-deploy readiness check URL | Production environment variable | `compose-production-deploy.yml` |
| `COMPOSE_PRODUCTION_AUTO_DEPLOY_ENABLED` | Repository variable | repository | Ops | Explicit `true` opt-in after manual rehearsal; absent/false prevents automatic master deployment | Repository variable | `compose-production-deploy.yml` |
| `STAGING_HEALTHCHECK_URL` | Environment variable | `staging` | Ops | Staging post-deploy readiness check URL | Environment variables | A1/A5 deploy workflow |
| `ALERT_SLACK_WEBHOOK_URL` | Secret | `staging`, `production` | Observability | Slack incoming webhook for alert routing | Environment secrets | A4 alert routing |
| `ALERT_EMAIL_TO` | Environment variable | `staging`, `production` | Observability | Email destination for alert routing | Environment variables | A4 alert routing |
| `ALERT_EMAIL_FROM` | Environment variable | `staging`, `production` | Observability | Sender identity for alert emails | Environment variables | A4 alert routing |
| `PAGERDUTY_ROUTING_KEY` | Secret | `production` | Observability | Optional PagerDuty Events routing key for P0 escalation | Environment secrets | A4 alert routing |

## Setup Procedure

1. Create `staging` and `production` under GitHub -> Settings -> Environments.
2. Configure protection rules:
   - `staging`: no hard approval gate by default; allow M5 wave branches and `integration/m5-rc`.
   - `production`: require at least one reviewer, restrict deployments to `master` and release tags, and disable admin bypass when the GitHub plan supports it.
3. Add environment variables first. These values are visible to workflow logs when printed, so never put credentials in variables.
4. Add environment secrets second. GitHub masks secret values in logs, but workflow authors must still avoid printing or passing them through command-line arguments.
5. Keep `BACKUP_DATABASE_URL` and `BACKUP_AGE_RECIPIENT` as repository secrets for the scheduled backup workflow. The recipient is public-key material, but treating it as workflow configuration avoids accidental mismatch with the recovery identity. Never store the corresponding age identity in GitHub or on the production VPS.
6. Install the root-owned VPS entry point and forced-command `monexus-deploy` identity before setting the production SSH values; follow [`compose-production-deploy.md`](./compose-production-deploy.md). Keep `COMPOSE_PRODUCTION_AUTO_DEPLOY_ENABLED` false until the protected manual rehearsal succeeds.
7. Generate `MFA_ENCRYPTION_KEY` only in an approved secret-management session; it must be a standard-base64 encoding of exactly 32 bytes. Do not paste it into shell history, chat, PRs, or `.env.example`. The deploy preflight and production server startup both reject missing, non-canonical, or wrong-length values.
8. Generate `ABUSE_HASH_KEY` in a separate approved session with the same canonical 32-byte base64 requirement. It is not a JWT, MFA, or encryption key and must not be reused for any other purpose. Set `ABUSE_PROTECTION_MODE=enforce`, `REDIS_ENABLED=true`, and `REDIS_REQUIRED=true` before deploying; both startup and preflight reject a production shortcut.
9. Generate `ALTCHA_HMAC_KEY` in a third approved session with the same canonical 32-byte base64 requirement. It must be independent of `JWT_SECRET`, `MFA_ENCRYPTION_KEY`, and `ABUSE_HASH_KEY`. Set `HUMAN_VERIFICATION_PROVIDER=altcha` for the default production path. Turnstile is optional: keep its secret/site/hostname trio only while rolling from Turnstile or as a rollback adapter (`HUMAN_VERIFICATION_PROVIDER=turnstile`). Never treat Turnstile as the only production path.
10. For the dedicated Compose staging path, keep application runtime secrets in `/etc/monexus/staging.env`; configure only the five `STAGING_SSH_*` deployment values and `STAGING_HEALTHCHECK_URL` in the GitHub `staging` Environment. Pin the host key rather than allowing CI to accept a new key automatically.

## Rotation Rules

| Secret group | Rotation trigger | Rotation steps |
| --- | --- | --- |
| `JWT_SECRET` | Suspected signing leak, operator departure, or scheduled security rotation | Add new value to environment, deploy, revoke all refresh tokens, force re-login, retain incident note. |
| `MFA_ENCRYPTION_KEY` | Suspected key exposure, loss, or planned cryptographic rotation | **Do not overwrite in place.** Existing encrypted TOTP seeds require the old key. First approve a keyring/re-encryption migration design and rehearse it in staging. If the key is unavailable, use the two-person offline break-glass reset for each affected admin, force fresh MFA enrollment, and retain the incident/case references. |
| `ABUSE_HASH_KEY` | Suspected correlation-key exposure or scheduled rotation | Treat existing Redis keys and historical HMACs as non-portable across the rotation. Deploy a new key to every instance together, allow old limiter windows to expire, and record the incident/case reference. Do not reuse JWT/MFA material or backfill raw identifiers. |
| `/run/secrets/monexus_auth_network_key_v1` | Scheduled rotation or suspected exposure | Use JSON keyring format (`{ "activeKeyVersion": 2, "keys": { "1": "<old>", "2": "<new>" } }`) on all API instances so active 30-day snapshots remain decryptable while new captures encrypt with `v2`. After 30 days (when `v1` rows expire and are purged by `sessionRetentionCron`), drop `v1`. Do not reuse any other secret or backfill historical raw IP/UA. |
| `ALTCHA_HMAC_KEY` | Suspected HMAC exposure or scheduled rotation | Generate a new independent 32-byte key, deploy it to every API instance together, and treat in-flight challenges as invalid. Do not reuse JWT, MFA, or `ABUSE_HASH_KEY` material. |
| Turnstile secret (optional adapter) | Provider compromise, hostname change, scheduled rotation, or rollback to the Turnstile adapter | Create/rotate the Turnstile secret in the provider console, update the environment secret and exact hostname allow-list, deploy, then validate on the real staging hostname. Never place the secret in frontend build variables. Not required when `HUMAN_VERIFICATION_PROVIDER=altcha`. |
| Redis credential | Redis access leak, operator departure, or managed-service rotation | Rotate the self-hosted Redis password or provider credential, update `REDIS_URL`/`REDIS_PASSWORD` atomically on every backend instance, deploy, and verify registration fails closed during any unavailable window rather than falling back locally. |
| PostgreSQL credentials | DBA rotation window or access leak | Create new DB role credential, update GitHub environment and host env, restart backend, then remove old credential. |
| SMTP credentials | Provider rotation window or mail abuse incident | Rotate provider credential, update environment secret, redeploy/restart backend, send test password-reset email in staging. |
| Integration credential encryption root | Scheduled rotation or suspected exposure | Back up DB and separately escrow roots; deploy new current plus old previous root to all API instances; run each service's admin `config/rewrap` with its current version. Rewrap all drafts and retained revisions, verify historical processing and restore rehearsal, then remove previous. Never replace historical business bindings. Root rotation does not revoke compromised provider credentials. |
| Storage credentials | Storage provider rotation window or object access leak | Create least-privilege replacement key, update environment secret, smoke upload/download in staging, revoke old key. |
| `METRICS_TOKEN` | Scrape target leak or monitoring staff change | Update backend env and Prometheus scrape config in the same window, then restart backend. |
| Deploy SSH key | Deploy host operator change, runner compromise, or scheduled rotation | Add new public key to deploy user, update environment secret, dry-run deploy, remove old public key. |
| Alert routing credentials | Webhook/channel change or incident leak | Rotate webhook/routing key, send staging test alert, then update production. |
| `SENTRY_AUTH_TOKEN` | Observability owner change or API token scope change | Create scoped replacement token, update environment secret, run A3 alert-rule dry-run, revoke old token. |

## GitHub vs Doppler vs Vault

| Option | Role | Advantages | Costs / risks | Decision |
| --- | --- | --- | --- | --- |
| GitHub Actions Environments | Default | Already available where workflows run; supports environment secrets, environment variables, deployment protection rules, reviewers, and branch restrictions. | Tied to GitHub Actions; local host env still needs operator discipline; complex cross-repo sharing is limited. | Use now. |
| Doppler | Optional future layer | Can sync Doppler-managed secrets into GitHub repository, organization, or environment secrets, and can sync unmasked values as GitHub variables. Source: [Doppler GitHub Actions integration](https://docs.doppler.com/docs/github-actions). | Adds another SaaS, access model, audit surface, and source of truth. Existing GitHub secret values cannot be imported directly through GitHub's API. | Compare only; do not make it a default dependency. |
| HashiCorp Vault / HCP Vault | Optional future layer for larger ops | Centralized, audited privileged access and secret management; supports static secrets, certificates, identity, third-party secrets, and database secret plugins. Source: [What is Vault?](https://developer.hashicorp.com/vault/docs/what-is-vault). | Self-hosted Vault is operationally heavy; even managed HCP Vault adds policy, auth, network, and availability work beyond M5's minimum path. | Compare only; use later if MoNexus needs dynamic credentials or centralized multi-system secret governance. |

## Handoff Notes

- A1/A5: declare `environment: staging` or `environment: production` on deploy jobs before reading deploy secrets.
- A3: use `SENTRY_AUTH_TOKEN` only for alert-rule automation; DSNs are for event ingestion.
- A4: default to `ALERT_SLACK_WEBHOOK_URL` or email; `PAGERDUTY_ROUTING_KEY` is optional and production-only.
- A6/A8: link this inventory in rollback/runbook sections and avoid duplicating secret values.
- Operators: never paste values into docs, PR comments, issue comments, workflow logs, or screenshots.
- Security/Ops: retain access-controlled recovery escrow for `MFA_ENCRYPTION_KEY`; losing it does not permit seed export or an HTTP bypass, it requires controlled per-admin MFA reset/re-enrollment.
- Security/Ops: own the separate `ABUSE_HASH_KEY` and `ALTCHA_HMAC_KEY`. Keep optional Turnstile credentials only while that adapter is selected or retained for rollback. Never add a protection-bypass setting to a production environment; use the registration switch and incident process when dependencies are unhealthy.
