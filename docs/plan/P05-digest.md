# P05: Digest

**Wave 2. Suggested model: GPT Sol (high, Fast). Kind: build. Needs P01, P02, P03 merged.**

## Goal

Each person gets one message with what waits for them, not one message per card. This is beat 1.

## Allowed files

`agent/lib/digest.ts`, `agent/lib/slack-dm.ts` (new), `agent/schedules/digest.ts`, `scripts/digest-now.mjs` (new), `tests/digest/**`.

P04 runs at the same time and owns `agent/lib/slack-post.ts` and `tests/support/**`. Do not import from them. Keep what you need in `agent/lib/slack-dm.ts` and inside `tests/digest/`. P08 removes any duplication.

## Read first (eve)

`schedules.mdx` (the handler form, `run`); in `channels/slack/reference.mdx` the sections "Proactive sessions" and "Slack API calls outside a handler".

## Build

- **`sendDigests(now, deps?)`**:
  1. `desk.listDigests()`.
  2. For each entry: `desk.listWaiting(actor)`, `drawDigest`, and one direct message to that Slack user. The user id is the last part of the actor.
  3. One person's failure must not stop the others. Collect failures and report a count at the end.
- **No model call.** Post with the Slack Web API directly (`callSlackApi` and the bot token), not with `to(...).send(...)`, which starts a model turn.
- Open the direct message in the way that works with the scopes the architecture allows (`chat:write`, `im:write`). If it can't be done with those scopes, record a blocker; do not add a scope.
- `deps` lets a test pass a fake desk, a fake Slack `fetch` and a clock. In production it defaults to the real ones.
- A person with nothing waiting gets no message. The desk already leaves them out; do not send "nothing to do".
- **`scripts/digest-now.mjs`** sends the digests once, now. The demo and the owner's live run use it, so nobody waits for the cron. It reads the same environment as the agent.
- Leave the cron in `agent/schedules/digest.ts` as it is unless eve rejects it.
- Log how many digests were sent and how many failed. Never log a name, an item's text or a token.

## Acceptance tests

With the stand-in in-process, the unchanged fixture and a fixed clock:

- Two direct messages are sent: one to the reviewer's Slack user, saying 3 waiting with 1 urgent and the oldest due in 15 minutes; one to the account owner's, saying 2 waiting.
- The approver, the lead and the Legal member get nothing.
- After the reviewer escalates `c-102` to Legal (call the stand-in directly), the next run sends the Legal member a digest with 1 waiting, and the reviewer's says 2.
- If Slack refuses one person's message, the other is still sent, and the result reports one failure.
- If the desk is down, nothing is sent and the function reports it without throwing an unhandled error.
- No test makes a model call or opens a network connection outside the process.
- `pnpm run check` passes.

## Out of scope

Quiet hours, re-raising a card near its due time, and alerts.
