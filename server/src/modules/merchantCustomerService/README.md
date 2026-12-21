# merchantCustomerService

Merchant customer service Tier 0-1 configuration, minimum-4 draft validation & sensitive pre-check, free tool-free AI draft assist, fixed 3-case preview release gate, immutable knowledge versioning with canonical NFC `contentHash`, monotonic `authEpoch` anti-ABA controls, and admin circuit-breaker management.

## Boundaries & Red Lines

- **Tier 0-1 only**: strict Zod `.strict()` schemas forbid Tier 2 custom system prompts and Tier 3 BYOK keys/endpoints.
- **AG-05 acyclic**: `preSales` and `support` depend on this module; this module never imports `merchant`, `admin`, `support`, `preSales`, or `customerServiceAi`. Staff read-only summary (`GET /api/merchant-support/customer-service/summary`) is mounted in `modules/support/routes.ts`.
- **AI-safe projection isolation**: `markAiSafe` is called exclusively in `draftAiContext.ts` and `previewAiContext.ts`. `keywords` and `questionVariants` participate only in server-side `lib/ai/csLexicalRetrieval.ts` and never enter LLM prompts.
- **Zero unpublished prose persistence (`AI-R20`)**: free draft suggestions are never persisted until explicitly saved by the owner; `MerchantCsPreviewPass.caseResults` stores only closed outcome codes and `citedItemKeys`, never candidate reply text.
- **Zero fake embeddings (S-0)**: published snapshots freeze per-item NFC `contentHash` + `contentHashVersion` only, with zero fake embedding model/dimension metadata and zero embedding API calls.
- **Anti-ABA lock order**: publish, switch updates, pause/resume, and rollback acquire `Slot 4 SH -> Slot 6 EX (MerchantCsConfig FOR UPDATE) -> [Slot 7 SH] -> Slot 8 EX`, monotonically incrementing `authEpoch` and discarding active shop AI tasks.
