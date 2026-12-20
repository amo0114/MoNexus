# customerServiceBilling

Per-shop (`merchantId`) paid customer service commercial ledger, plan catalog, protected tri-state rollout control, contiguous service period lifecycle, quota conservation contract, one-time idempotent refund adjustment, and outage compensation.

## Boundaries & Red Lines

- **Wallet single-writer**: all point debits and refunds flow strictly through `modules/wallet/` (`spendInTx` with `buckets: ['general']`, `refundInTx` with explicit positive `amount`), preceded on debits by `points/spendingPolicy.ts` `assertSpendingNotRestricted`. Zero-amount refunds (`refundPoints === 0`, `reasonCategory = 'no_refund'`) never call `wallet`.
- **AG-05 acyclic**: `preSales` and `support` depend on this module, so this module never imports `merchant`, `admin`, `support`, `preSales`, or `customerServiceAi`.
- **Hard kill-switch (`AI_OUTBOUND_HARD_DISABLED`, S2)**: purchase, renewal, and trial follow the strict order `identity/access -> idempotent replay -> AI_OUTBOUND_HARD_DISABLED (503 CS_AI_HARD_DISABLED, zero debit) -> delivery/price/version -> spending restriction & wallet debit`.
- **Immutable idempotent receipts**: idempotent write endpoints (`POST /purchase`, `POST /trial`, `POST /refund-adjustment`, `POST /outage-compensation`) return strictly write-once receipt fields (`order`/`compensation` + immutable FK ids `entitlementId`/`periodGroupId`/`quotaLedgerId`) rather than mutable live `CustomerServiceEntitlement` rows, ensuring exact replay parity across all subsequent lifecycle or adjustment mutations; callers inspect current entitlement state via `GET /entitlements/:id`.
- **Ownership & anti-enumeration**: owner-only on merchant routes (`staff` receives `403`); cross-shop `orderNo`/`entitlementId` always returns `404`; suspended owners are restricted to whitelisted read-only `GET /orders*` and `GET /entitlements*` reconciliation routes and never echo raw `idempotencyKey`.

## Global Lock Order

- Admin plan CRUD & tri-state rollout writes: `Slot 2 EX (20261008)`
- Purchase / renewal / trial: `Slot 2 SH -> Slot 3 SH (owner uid) -> Slot 4 SH (Merchant) -> Slot 6 EX (cs-billing:<merchantId>) -> Slot 7 EX (PeriodGroup / Entitlement id ASC) -> Slot 7.5 (PointAccount via wallet) -> [Slot 8 EX on trial override]`
- Refund adjustment & outage compensation (shared lock order): `Slot 6 EX (cs-billing:<merchantId> -> PurchaseOrder FOR UPDATE) -> Slot 7 EX (PeriodGroup / Entitlement id ASC) -> [Slot 7.5 via wallet] -> [Slot 8 EX on active revocation]`
- Lifecycle cron (`cs-entitlement-lifecycle`, `defineLeasedCron`): `Slot 6 EX -> Slot 7 EX`
- M3b quota consumption contract (`consumePaidReplyQuotaInTx`): `Slot 7 EX (PeriodGroup -> Entitlement)` without locking any conversation rows.
