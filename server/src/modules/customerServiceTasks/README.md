# customerServiceTasks

Pure data-leaf module for `CustomerServiceAiTask` queueing, debounce schedule calculation, and invalidation (`superseded` / `discarded_stale`).

## Architectural Boundary (AG-05)

- **Imports ONLY**: `@prisma/client` and `server/src/lib/*`.
- **NEVER imports**: `preSales`, `support`, `orders`, `customerServiceBilling`, `merchantCustomerService`, or `customerServiceAi`.
- **Lock Order**: Operates strictly at global slot `8` (`CustomerServiceAiTask FOR UPDATE`, `ORDER BY id ASC`), always after callers hold slot `5` (`PreSalesConversation` / `SupportTicket`) or slot `6` (`MerchantCsConfig`).
