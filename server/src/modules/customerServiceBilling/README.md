# customerServiceBilling

Commercial billing and contiguous service-period entitlement ledger for paid customer service (`add-paid-customer-service-v1`).

## Current Stage (M1)

- Contains read-only logical entitlement & service-period evaluation (`readEntitlement.ts`), consumed by `preSales` and `support`.
- Write services (plan CRUD, trial/paid purchase via `wallet`, renewal, admin refund adjustment, outage compensation, and `cs-entitlement-lifecycle` cron) are implemented in M2.
