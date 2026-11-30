# Fulfillment providers

Provider-neutral boundary between the order core and external fulfillment
systems including Xboard and HTTP v1 instances. The core owns order status, points, inventory and
settlement; a provider owns its task tables, remote protocol and evidence.

| File | Responsibility |
| --- | --- |
| `../../extension-contracts/fulfillment.ts` | `FulfillmentProvider` contract. |
| `registry.ts` | Static registry and dynamic HTTP resolver, wired by `bootstrap/extensions.ts`. |
| `coordination.ts` | Refund and cancellation hooks for persisted owners, transactional status subscriptions, and provider-owned background jobs. |
| `apply.ts` | Core result application: deliver + capture held points, or refund an undelivered order. |
| `jobProvider.ts` | Core job engine: `createJobFulfillmentProvider(adapter)` gives an `ExternalFulfillmentAdapter` durable jobs (`FulfillmentJob`), lease, retry, reconcile, refund coordination and delivery. |
| `offerBinding.ts` | Admin-side validation of `Offer.externalIntegration` / `externalSku` for registered providers. |

Rules:

- Every refund path calls `onOrderRefundedInTx` inside its transaction (Order
  already locked; lock Order before any provider task) and `afterOrderRefunded`
  after commit. Dispatch uses the union of Order and FulfillmentJob owners.
- Providers never write points or settlement directly. After verifying remote
  evidence and winning their own task CAS under the Order lock, they call
  `deliverExternalResultInTx` / `refundUndeliveredExternalOrderInTx` in the same
  transaction. A timeout, 404 or "not found" is never proof that nothing
  happened remotely; refund only on provider-proven absence or cancellation.
- Order status hooks run in the order transaction. Owner-specific work uses
  `onOrderStatusChangedInTx`. Faka uses `onAnyOrderStatusChangedInTx` to recompute
  shared user benefits even when another provider owns the changed order.
- Remote calls stay outside database transactions.
- Cancelling an unfinished order is decided **before** any refund by
  `orders/cancellation.ts:assessAndBlockCancellationInTx` (Order locked by the
  caller). It asks the persisted owners and independently checks merchant
  provisioning before returning one of
  `safe_to_finalize` (nothing dispatched, dispatch now blocked — only this
  refunds immediately), `reconcile_required` (cancel intent recorded, query /
  cancel / revoke queued; the existing result path refunds or delivers),
  `already_executed`, or `unsupported` (merchant webhooks after a possible
  dispatch, or a task whose provider cannot answer — never auto-refund).
  `onOrderRefundedInTx` stays the post-decision hook; do not call it to find
  out whether a cancel is safe.

## Adding a provider

Full developer guide (contract semantics, binding, purchase UI, lifecycle, tests):
[`docs/fulfillment-provider-guide.md`](../../../../docs/fulfillment-provider-guide.md).

1. Implement `ExternalFulfillmentAdapter` (see `plugins/demoLicense/adapter.ts`):
   `execute`/`query` must be idempotent on `operationKey` and map remote
   results to `RemoteObservation`; only `failed_without_effect` /
   `cancelled_before_effect` refund. Add `cancel` only if the remote can
   durably block a late execution; without it a cancel request converges by
   `query`, and a real remote success still delivers the open order. `prepare` validates `extensionInput`
   (sent by the frontend as `extensionInput` on `POST /orders`).
2. Register it in `bootstrap/extensions.ts` with `createJobFulfillmentProvider`.
3. Bind an Offer: `externalIntegration = <id>`, `externalSku = <sku>`,
   `deliveryMode = manual_service` (platform product create API; the template
   must allow `external_provider`, currently `subscription`).
4. Optional purchase UI: add a hook to `src/extensions/registry.ts`
   (contract in `src/extensions/purchase.ts`).

A provider with its own task model (Xboard) implements `FulfillmentProvider`
with a `checkout` extension directly; it must keep the same rules.

The `demo_license` example (SKUs `demo-license`, `demo-pending`,
`demo-unknown`, `demo-fail`) is registered outside production only. Engine
coverage: `__tests__/fulfillment-job-engine.test.ts`; cancellation barrier:
`__tests__/order-cancellation-bridge.test.ts`.

`check:architecture` rejects imports of provider implementations
(`modules/fakaBridge`, `trafficReset`, `xboardAccounts`, `lib/fakaBridge`,
`plugins/`) from this module, the contract, order creation, checkout preview,
`orders/fulfillment.ts`, admin arbitration and merchant reject. Xboard-only
features (capacity, catalog import, SKU rebind, bot, admin task pages) still
live in their own modules and name `faka_bridge` directly.

## HTTP v1 operations

The host starts a single generic job poller in `worker` and `all` roles.
Configuration changes affect intake. Each job uses its immutable revision for
execute, query, and cancel. The [Python reference and provider OpenAPI](../../../../examples/http-fulfillment-provider/README.md)
describe the external contract.

The admin order review queue shows unresolved jobs and unavailable frozen
revisions. Monitor `monexus_order_lifecycle_backlog{state="fulfillment_reconcile"}`
for a sustained reconciliation backlog and
`monexus_order_lifecycle_events_total{operation="fulfillment",outcome="config_unavailable"}`
for unavailable credentials. A `succeeded_after_refund` event requires the
operator to verify and revoke the remote effect. The review API can record
externally verified delivery or cancellation evidence for eligible orders.
