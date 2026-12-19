# preSales

Independent buyer ↔ merchant pre-sales customer service module (`add-paid-customer-service-v1`).

## Isolation & Security Contracts

- Completely isolated from `SupportTicket` (does not consume platform ticket or order conversation quotas; no platform escalation; no `Order` linkage).
- All buyer writes require `authenticate → requireActiveUser → requireVerifiedEmailStrict` (ignores `emailVerificationRequiredForValue=0`, ban check first).
- V1 pre-sales is strictly plain-text only: `rejectPreSalesAttachments` rejects multipart/attachment payloads with `400 CS_ATTACHMENTS_NOT_SUPPORTED`.
- Cross-user and cross-shop access returns `404` (anti-enumeration). Merchant queries always exclude `buyerUserId = member.userId`.
- All creation, message, context-product switch, and handoff transactions strictly follow the global monotonic lock order (`0 → 0.5 → 2 → 3 → 4 → 5 → 6 → 7 → 8`).
- `cs-presales-grace-close` runs via `defineLeasedCron` (`CronLease`) every 15 minutes; write endpoints also enforce real-time logical period-group status (`active | grace | closed`) independent of cron lag.
