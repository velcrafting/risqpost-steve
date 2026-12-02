# Build plan

Eight packages take Steve from a skeleton that builds to six working beats. The design is fixed in [`docs/architecture.md`](../architecture.md); a package implements, it does not redesign.

## Roles

| Role | Who | Does |
|---|---|---|
| Lead | Claude Fable | Wrote the architecture, contract and these packages. Rules on changes to them |
| Steward | Claude Opus | Runs this plan: dispatches each package, reviews the result against its brief, merges. See [`steward.md`](steward.md) |
| Builders | Codex, GPT Sol (high, Fast) | Build one package each, in its own worktree and branch |
| Owner | The project owner | Supplies what only a person can ([`owner-checklist.md`](owner-checklist.md)), and does the live run |

## Packages and order

| Wave | Package | Makes true | Depends on |
|---|---|---|---|
| 1 | [P01](P01-contract-tooling.md) Contract tooling | Types come from the contract; one `check` command runs everything | none |
| 1 | [P02](P02-standin-desk.md) Stand-in desk | A server answers the whole contract from the fixture | none |
| 1 | [P03](P03-drawing.md) Drawing | Desk data becomes Slack cards | none |
| 2 | [P04](P04-button-lane.md) Button lane | Beats 2, 4, 5, 6 by click | P01, P02, P03 |
| 2 | [P05](P05-digest.md) Digest | Beat 1 | P01, P02, P03 |
| 2 | [P07](P07-second-desk-and-live-run.md) Second desk and live run | A second desk; everything the owner needs to run it live | P02 |
| 3 | [P06](P06-conversation-lane.md) Conversation lane | Beat 3, and questions in words | P04 |
| 4 | [P08](P08-integration.md) Integration | The six beats proven end to end; the evidence written up | all |

Packages in one wave run at the same time. Their allowed files never overlap. Target dates: wave 1 on 3 December, wave 2 on 4 to 5 December, wave 3 on 6 to 7 December, wave 4 on 8 December, live run on 9 December, video on 10 December.

## The six beats

1. One message: how many cards wait for you, and how long the oldest has left.
2. A card with the item, why it matters and the drafted choices. You approve one.
3. You edit the wording. The edit is checked before it is accepted.
4. You escalate with a reason. Another person approves later, even after a restart.
5. A person without the role is refused. A person who can't see an item gets no card for it.
6. Every decision leaves one line: who, what, when.

## Rules for every package

A brief adds only what is specific to it. These apply to all.

**Read first, in order:** `AGENTS.md`, `README.md`, `docs/architecture.md`, `contract/desk.openapi.json`, your brief, then the eve documents your brief names (under `node_modules/eve/docs/`). Read the eve documents before you write eve code; do not rely on memory of eve.

**Setup, once:** `pnpm install`. Run every eve command with `EVE_TELEMETRY_DISABLED=1`.

**You run non-interactively.** Nobody will answer a question. When you would ask one, write it under a dated heading in `docs/decisions.md` with the options, take the conservative option, and continue. Mark any choice that is hard to reverse.

**Allowed files.** Write only the paths your brief lists, plus `docs/decisions.md` (append only). If the work needs another file, do not change it: record why in `docs/decisions.md` and finish the rest.

**Shared files.** `package.json` and `pnpm-lock.yaml` belong to P01 in wave 1 and to the steward afterwards. If you need a script or a dependency, name it in your end message. Add no dependency unless your brief allows it.

**Fixed files.** Never change `contract/**`, `agent/agent.ts`, `agent/connections/desk.ts`, `agent/lib/actor.ts`, `agent/lib/config.ts`, `agent/lib/desk-client.ts`, `docs/architecture.md`, `docs/plan/**` or `LICENSE`. If one is wrong, say so in `docs/decisions.md` and your end message.

**Tests.** Use `node:test`. Expected results come from the architecture, the contract and the fixtures, never from the code's own output. No network, no model call, no real Slack. Never loosen a test to make it pass.

**The gate:** `pnpm run check` must pass before you finish.

**Hard limits.** No merge, no push to `main`, no force-push, no deleted branches, no publishing. No secret printed, written or asked for. No real person, account, handle or company other than risqpost. Nothing installed globally. No paid model call.

**End message.** Branch and last commit; the output of `pnpm run check`; each decision you recorded; anything you could not do and why; anything you need from the steward.

## What "done" means for the whole plan

- `pnpm run check` passes on `main`.
- P08's end-to-end test drives all six beats.
- The owner has done the six beats in a real Slack workspace without opening another tool.
