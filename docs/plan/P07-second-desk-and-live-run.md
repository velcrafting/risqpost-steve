# P07: Second desk and live run

**Wave 2. Suggested model: GPT Sol (high, Fast). Kind: build. Needs P02 merged.**

## Goal

A second desk on a different subject runs on the same Steve with no code change, and the owner has everything needed to run Steve in a real Slack workspace.

## Allowed files

`desks/**` (except `desks/risqpost/fixtures/desk.json`), `standin/as.mjs` (new), `slack/**` (new), `docs/run-live.md` (new), `.env.example` (new), `tests/desks/**`.

## Read first (eve)

`channels/slack/index.mdx` ("Set up", the self-managed tab); `channels/slack/reference.mdx` ("Manage Slack credentials yourself", "Troubleshoot Slack delivery"); `reference/cli/index.md` (`eve dev`, `eve build`, `eve start`); `guides/deployment/self-hosting.md`.

## Build

1. **A second desk:** `desks/invoices/fixtures/desk.json`, in the same shape as the risqpost fixture. Subject: approving supplier invoices at a made-up company. Two groups (for example "Under 1,000" with one approver, and "Over 1,000" with second approval and an escalation reason "Needs the finance lead"), four people, five cards, and at least one check of each kind. Made-up names only. Nothing in it may mention posts, brands or risqpost.
2. **`desks/README.md`:** what a desk is, the fixture's shape field by field, and how to add one. **`desks/risqpost/README.md`** and **`desks/invoices/README.md`:** one short page each on the story the fixture tells.
3. **Role switch:** `standin/as.mjs <person id>` rewrites `standin/actors.local.json` so that the owner's own Slack actor maps to that fixture person. The owner's actor is read from `STEVE_DEMO_ACTOR` in the environment. It lets one person play every role in a demo. It prints who they now are and never prints the actor.
4. **Slack app manifest:** `slack/manifest.json`, for a self-managed app. Start from the manifest eve generates if it offers one, and cut it down. It must have exactly the scopes and events in `docs/architecture.md` (rule 7), interactivity on, and the messages tab on so people can write to Steve directly. The request URL is a placeholder.
5. **`.env.example`:** every variable the agent, the stand-in and the scripts read, with a comment each and no values.
6. **`docs/run-live.md`:** numbered steps for the owner, from nothing to the six beats in Slack: create the app from the manifest; put the two Slack values in `.env.local`; set a model credential through eve's `/login`; start the stand-in; start `eve dev`; give Slack a public URL; map the actor; send a digest; do each beat, saying who to switch to with `standin/as.mjs`. Then the same six beats on the invoices desk by changing `STANDIN_FIXTURE`. Say plainly which steps handle a secret, and that the owner does those.

## Acceptance tests

- The stand-in loads the invoices fixture, and a decide, a check failure, an escalation and a refusal each behave by the same rules as on the risqpost fixture.
- Both fixtures have the same set of top-level keys and the same keys per person, group, check and card.
- No file under `agent/` or `standin/` contains the words "post", "brand", "account", "invoice" or "risqpost" outside comments that point to `desks/`. (Write the test to search the code, and list any exception it allows.)
- `slack/manifest.json`: the bot scopes are exactly `app_mentions:read`, `chat:write`, `im:history`, `im:write`; the bot events are exactly `app_mention`, `message.im`; interactivity is on.
- `standin/as.mjs` with an unknown person id changes nothing and exits with an error.
- `.env.example` has no value on any line, and names every variable that `agent/lib/config.ts`, the stand-in and the scripts read.
- `pnpm run check` passes.

## Out of scope

Creating the Slack app, any credential, any deployment. Those are the owner's.
