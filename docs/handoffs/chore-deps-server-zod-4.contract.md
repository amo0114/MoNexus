# Task contract — chore-deps-server-zod-4

Owner authorization recorded in the 2026-12-02 Task 3 handoff covers local planning, implementation, isolated verification, and commits in the assigned worktree. The base is `origin/develop@4c9a177591758eb898253b9af2c5b90bc6a03ce4` and the branch is `chore/deps-server-zod-4`.

## Scope

- Pin the server runtime to `zod@4.6.7`. Verify the official tarball integrity and lifecycle hooks, and check the installed version against the `openai@7.28.0` peer range.
- Audit Zod schemas and consumers in `server/src/`. Preserve validation semantics, paths, error codes, defaults, unknown-key policies, and coercion. Bound the content copilot `targetFields` array to the supported field count and audit other collection limits.
- Add backend regressions for early collection rejection, HTTP validation errors, product boolean defaults, inventory size issues, and copilot field limits.
- Allowed files are the Zod entries in `server/package.json` and `server/package-lock.json`, necessary migration and regression changes in `server/src/`, and these two handoff documents. All other dependencies, root packages, CI, deployment configuration, and `master` are outside scope. The task uses the Zod v4 runtime.

## Acceptance

- Both npm clean installs, the dependency tree check, Prisma generation and migrations, the backend build, the full backend test command, and the architecture and migration checks complete successfully. The npm audit no longer lists GHSA-mrhx-c7xc-m3w5 for Zod.
- Backend verification uses a dedicated `postgres:16-alpine` container named `monexus-deps-zod-4-tests` with an ephemeral loopback port and database `monexus_test_deps_zod_4`. Remove the container after verification.
- Record commands, exit codes, test counts, audit delta, verified revision, and any skipped checks in the handoff. Finish with a clean worktree and Conventional Commits. Authorization covers local commits only.
