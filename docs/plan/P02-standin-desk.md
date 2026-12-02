# P02: Stand-in desk

**Wave 1. Suggested model: GPT Sol (high, Fast). Kind: build.**

## Goal

A small server answers the whole desk contract from one fixture file, following the rules table in `docs/architecture.md` ("The stand-in desk"). It is the desk for the demo and the fake for every later test.

## Allowed files

`standin/**`, `tests/standin/**`.

Do not change `desks/risqpost/fixtures/desk.json`. If the fixture can't express a rule, record it.

## Build

- `standin/server.ts`: `node:http`, no framework, no dependency. Settings as the architecture lists them (`STANDIN_FIXTURE`, `STANDIN_PORT`, `DESK_TOKEN`, `standin/actors.local.json`).
- Keep the rules apart from HTTP: `standin/desk.ts` holds the state and the rules as plain functions; `standin/server.ts` only parses requests and writes responses. Tests call both.
- Export `createStandin({ fixture, actors, token, now })` returning `{ handle(request), listen(port), close() }`, so a test starts one in-process with a fixed clock and its own actor map.
- Every response body matches the contract's schemas exactly: no extra fields.
- Every error is a `Problem` with a `message` in plain words that a person could act on. A refusal names the role needed.
- `standin/README.md`: how to run it, and how the actor map works.

## Acceptance tests

One test or more for every row of the architecture's rules table. Expected results come from that table and the fixture. In particular:

- **Identity:** a missing or wrong bearer token is `401`. An unmapped actor is `403 unknown_actor`.
- **Visibility:** the reviewer gets `404` for `c-201` and `c-301`, and the same body as for a card id that doesn't exist. The account owner sees both.
- **Waiting:** the reviewer's list is `c-102`, `c-101`, `c-103`, in that order (urgent first, then soonest due).
- **Second approval:** the reviewer decides `c-101` with choice `a`: outcome `awaiting_approval`, and the card now waits on the approver with a `history_note`. The approver then decides: outcome `done`. The reviewer can no longer decide it: `403 refused`.
- **Checks:** text over 280 characters fails `length`. Text containing "we promise" fails `no-promise`, ignoring case. `decideCard` with failing text is `422` with every check result, and records nothing.
- **Escalate:** the reviewer escalates `c-102` with `r-legal`: the Legal member's waiting list now has it, with `decide` allowed and a `history_note` naming the reviewer and the reason. Escalate without a reason is `422 invalid_reason`.
- **Refusal:** the Legal member tries to decide `c-101`, which doesn't wait on them: `403 refused`.
- **Version and idempotency:** as the table says, including the same key with a different body.
- **Hold and skip:** as the table says.
- **Activity:** after the escalate-then-decide sequence on `c-102`, `listActivity` returns two receipts, oldest first, with summaries in the table's format (use a fixed clock).
- **Digests:** with the unchanged fixture, the reviewer has 3 waiting and 1 urgent; the account owner has 2 waiting and 0 urgent; nobody else appears.
- **Contract shape:** every response in the tests validates against its schema in `contract/desk.openapi.json`. Write a small validator for the subset of JSON Schema the contract uses; add no dependency.
- **Restart:** a new server from the same fixture has the starting state.

## Out of scope

The second desk's fixture and the role-switch tool (P07). Any Slack code.
