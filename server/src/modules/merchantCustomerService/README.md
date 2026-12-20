# merchantCustomerService

Merchant customer service configuration, knowledge versioning, free AI draft/preview gate, and channel toggles (`add-paid-customer-service-v1`).

## Current Stage (M1)

- Contains read-only configuration & service-hours snapshot queries (`readConfig.ts`), consumed by `preSales` and `support`.
- Write services (draft save, sensitive pre-check, free AI draft/preview gate, publish, pause, rollback) are implemented in M2.
