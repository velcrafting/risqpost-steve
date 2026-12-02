# P01: Contract tooling

**Wave 1. Suggested model: GPT Sol (high, Fast). Kind: mechanical.**

## Goal

The contract is the single source of the types, and one command checks the whole project.

## Allowed files

`scripts/generate-types.mjs`, `agent/lib/desk-types.ts`, `tests/contract/**`, `package.json`, `pnpm-lock.yaml`.

You own `package.json` and `pnpm-lock.yaml` in this wave. You may add `openapi-typescript` as an exact-pinned dev dependency, and nothing else.

## Build

1. **Generate the types.** `scripts/generate-types.mjs` reads `contract/desk.openapi.json` and writes `agent/lib/desk-types.ts`. Keep every exported name the file has today (`Card`, `CardSummary`, `Digest`, `Receipt`, `CheckResult`, `Person`, `Problem`, `ProblemCode`, `Priority`, `CardState`, `AllowedAction`), as aliases of the generated types, because other packages import them. The file starts with a comment that says it is generated and names the command.
2. **Scripts in `package.json`:**
   - `generate`: runs the generator.
   - `typecheck`: `tsc`.
   - `test`: `node --test` over `tests/`.
   - `check`: validate the project, check that generated types are current, type-check, test, `eve info`, `eve build`. It must set `EVE_TELEMETRY_DISABLED=1` itself.
   - `standin`: `node standin/server.ts` (P02 writes the file; the script may exist first).
3. **Contract tests** in `tests/contract/`.

## Acceptance tests

- The contract is valid OpenAPI 3.1, and every operation has an `operationId`.
- The operation IDs are exactly: `listDigests`, `listWaiting`, `getCard`, `checkEdit`, `decideCard`, `actOnCard`, `listActivity`.
- Every operation except `listDigests` requires the `X-Desk-Actor` header. Both writes require `Idempotency-Key`.
- Running the generator on an unchanged contract leaves `agent/lib/desk-types.ts` unchanged. A test fails when the file is stale.
- `agent/connections/desk.ts` allows exactly the six per-person operations (read the allow-list from the file's text; do not import it).
- `pnpm run check` passes.

## Out of scope

Changing the contract. If it has a defect, record it and tell the steward.
