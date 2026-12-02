# Handoff — chore-deps-server-zod-4

- [Task contract](chore-deps-server-zod-4.contract.md). Implementation owner is Codex. Updated 2026-12-02.
- Branch `chore/deps-server-zod-4`, worktree `/root/.t3/worktrees/MoNexus-new/t3-6bccc143-9ba28bf828c829de`, base `origin/develop@4c9a177591758eb898253b9af2c5b90bc6a03ce4`. Implementation revision `c0e61c21bbbbf2a177b68147bf0e3e4d412b5066`.
- Verification database is `monexus_test_deps_zod_4` in `monexus-deps-zod-4-tests`, mapped to `127.0.0.1:32768`. Independent review is pending.

## Changes

- Request validation and direct parsing use `.issues`. They retain the HTTP 400 `VALIDATION_ERROR` envelope and scoped or unscoped field paths. Explicit schema messages use v4 `error`, and inventory limit issues use `origin`. Generic issue wording and the number of details for oversized collections follow v4.
- Structured delivery records declare string keys. Product summary ID coercion declares the pipe's string input. Product list flags default to boolean `false`. Product and promotion create schemas own their defaults so omitted update fields stay absent. The v2 offer schema keeps `fixedStructuredContent` optional as accepted at runtime before the upgrade.
- `z.guid()` preserves the previously accepted UUID shape. Compatibility validators retain minute-precision timestamps, compact offsets, and unchanged URL output unless a caller explicitly normalizes it. Email formats, native enums, strict object policies, and unchanged coercion paths were reviewed. Zod v4 rejects unsafe integers at `.int()` boundaries.
- Content copilot `targetFields` and source-description field selections now have native array limits equal to their allowed field counts. The contract already requires both selections to contain unique values. Recommendation events and inventory retain their existing limits, which now reject an oversized array before parsing its elements.
- The collection audit also found HTTP arrays for admin permissions, review tags and report IDs, and product or offer attribute values. Permissions and tags accept duplicates before deduplication, report ID batches have no established cap, and the attribute checks belong to per-template Ajv schemas and their error contract. These arrays still rely on the HTTP body limit or downstream rules. Dashboard response schemas and the file-backed legal version registry are outside the request-validation boundary. Request schemas use no `z.set()` or `z.map()`.

## Supply chain

The official npm tarball SHA-512 equals the lock entry, and the tarball manifest contains no `preinstall`, `install`, or `postinstall`. `openai@7.28.0` accepts `^3.25 || ^4.0` and resolves to the same `zod@4.6.7` installation. [Zod registry metadata](https://registry.npmjs.org/zod/4.6.7), [OpenAI registry metadata](https://registry.npmjs.org/openai/7.28.0).

The server audit changed from eight findings (three moderate and five high) to seven (three moderate and four high). Both audits exit 1. GHSA-mrhx-c7xc-m3w5 was the only removed finding. [GitHub advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).

## Verification

Node `22.23.1` and npm `10.9.8` were used. Code verification ran against the implementation revision or its matching pre-commit files. The audit baseline used the `origin/develop` lockfile.

| Command | Exit and result |
| --- | --- |
| `npm ci --no-audit --no-fund && npm --prefix server ci --no-audit --no-fund` | 0, both clean installs succeeded |
| `npm --prefix server ls zod openai` | 0, `zod@4.6.7` deduped under `openai@7.28.0` |
| `npm --prefix server run db:generate` | 0 |
| `DATABASE_URL="$TEST_DATABASE_URL" npm --prefix server run db:migrate:deploy` | 0, 137 migrations applied |
| `NODE_OPTIONS=--max-old-space-size=4096 npm --prefix server run build` | 0 after declaring the coercion input type. The initial run exited 2 with a pipe input type error |
| `DATABASE_URL="$TEST_DATABASE_URL" TEST_DATABASE_URL="$TEST_DATABASE_URL" REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/zod-validation.test.ts` | 0, one file and seven tests passed |
| `DATABASE_URL="$TEST_DATABASE_URL" TEST_DATABASE_URL="$TEST_DATABASE_URL" REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/__tests__/auth-session-retention-and-backup.test.ts` | 0 with PostgreSQL 16.14 clients, one file and seven tests passed |
| `DATABASE_URL="$TEST_DATABASE_URL" TEST_DATABASE_URL="$TEST_DATABASE_URL" REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test` | 1 in the first run, 3,343 passed, 2 failed, 8 skipped. A second attempt with matching clients was interrupted, exit 130 |
| `DATABASE_URL="$TEST_DATABASE_URL" TEST_DATABASE_URL="$TEST_DATABASE_URL" REDIS_ENABLED=false API_RATE_LIMIT_MAX=3000 npm --prefix server test -- --retry=1` | 0 with PostgreSQL 16.14 clients, 346 files passed and 1 skipped. 3,345 tests passed, 8 skipped, 0 failed |
| `DATABASE_URL="$TEST_DATABASE_URL" TEST_DATABASE_URL="$TEST_DATABASE_URL" REDIS_ENABLED=true REDIS_URL=redis://127.0.0.1:32770 REDIS_CONNECT_TIMEOUT_MS=5000 REDIS_COMMAND_TIMEOUT_MS=5000 REQUIRE_REAL_REDIS_TESTS=true API_RATE_LIMIT_MAX=3000 npm --prefix server test -- src/modules/products/cacheRevocation.test.ts` | 1 on both the implementation and base revisions, four passed and two failed on each |
| `npm run test:architecture && npm run check:architecture && npm run check:migrations` | 0, 22 architecture tests and two migration tests passed |
| `npm --prefix server audit` and `npm --prefix server audit --json` | 1 due to the seven remaining findings |
| `git diff --check` and `git diff --cached --check` | 0 |
| `docker rm -f monexus-deps-zod-4-tests monexus-deps-zod-4-redis-tests` | 0, both containers removed |

The first full run exited 1 with 344 passed files, 2 failed files, and 1 skipped file. It recorded 3,343 passed tests, 2 failures, and 8 skips. System `pg_dump` 14.24 refused the PostgreSQL 16.14 server, which was also confirmed with a schema-only dump. PostgreSQL 16.14 client tools and libpq were extracted to a temporary directory from checksum-verified PostgreSQL APT packages. The backup test file then passed all seven tests with those tools. The other failure was the merchant-agent deadline test, where `AiGeneration_counts_check` rejected negative elapsed time from the existing `Date.now()` calculation.

The second full run used the matching PostgreSQL tools. It was stopped after the two-process HTTP fulfillment fixture failed around its 12-second startup deadline. That case passed in the first run. The third full run let Vitest retry each failing test once and completed successfully with `REDIS_ENABLED=false`.

The supplemental real-Redis run exited 1 with four passed tests and two failed pagination cache-key assertions. Both assertions also failed with Zod `3.25.76` at the unmodified base revision, where the same four tests passed. The test database and supplemental Redis instance at `127.0.0.1:32770` were exclusive to this task. The task branch and its Zod `4.6.7` installation were restored after the baseline check.

Browser E2E, GitHub Actions, and independent review were outside this local verification. The commits are local.
