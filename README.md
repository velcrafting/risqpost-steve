# risqpost-steve

Steve is an open-source Slack agent, built on [eve](https://eve.dev). He brings a decision to you where you already work, and you finish it there. No second tool, no lost focus.

Steve is made by risqpost, a platform that helps brands decide what, if anything, to say back when people post about them. risqpost is the first thing Steve works with. It is not the only thing he can work with.

**Status:** a starter agent that builds. No model, Slack app or desk is connected yet.

## Purpose

- **For a person:** every move to another tool costs minutes of focus. Steve sends one message with what waits for you, and each decision is finished in the thread.
- **For a company:** every decision is made by a named person with the right role, and leaves a record.
- **For a team:** hand a decision to the right person, such as Legal, in the same thread.

Steve never decides and never posts for you. He brings the decision and files the answer.

Owner: the risqpost project owner.

## How it is built

- **Core:** the digest, the card, approve, edit with checks, hold, skip, escalate, roles and receipts. Nothing in the core knows what kind of decision it carries.
- **Desks:** a desk connects one source of decisions through a small contract (what waits, show a card, check an edit, act, approve, show what happened). A desk is a plug-in: add a folder, change nothing in the core.
- **The risqpost desk** is the first one, on made-up data. A stand-in server comes first; risqpost's own engine connects later through the same contract.
- **A second, small desk** shows that the core is general.

The source system makes every rule: who may approve, which checks an edit must pass, where an escalation goes. Steve holds none of them.

## What the first version shows

1. One message: how many cards wait for you, and how long the oldest has left.
2. A card with the item, why it matters and the drafted choices. You approve one.
3. You edit in a modal. The edit is checked before it is accepted.
4. You escalate with a reason. Another person approves later, even after a restart.
5. A person without the role is refused. A person who can't see an item gets no card for it.
6. Every decision leaves one line: who, what, when.

## Rules

- **People decide.** Every write is an approval answered by a person.
- **Attribution, not impersonation.** Steve has his own credential and never holds a person's token. Each request names the person who acted, from Slack's signed request.
- **Least privilege.** Steve reads only messages sent to him. He does not read channels wholesale.
- **Made-up data only** in this repository. No real account, person or company.
- **No secrets** in this repository.

## Run and check

Needs Node 24 or newer and pnpm.

```sh
pnpm install
pnpm run check
```

`check` validates the project metadata, lists what eve found (`eve info`) and builds the agent (`eve build`). To talk to Steve locally, run `pnpm run dev`; this needs a model credential, which you set up yourself through eve's `/login`.

eve's command line sends usage telemetry by default. Set `EVE_TELEMETRY_DISABLED=1`, or run `pnpm exec eve telemetry disable` once.

## Next action

Connect a model and a Slack app, so that Steve answers a direct message. Then write the desk contract and the stand-in for the risqpost desk.

## Publication

`REPO_PROFILE.json` owns publication intent; it is local today. The licence is Apache-2.0 (`LICENSE`). Internal plans, receipts and work history stay private.
