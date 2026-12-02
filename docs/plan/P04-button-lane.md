# P04: Button lane

**Wave 2. Suggested model: GPT Sol (high, Fast). Kind: build. Needs P01, P02, P03 merged.**

## Goal

A person opens a card and decides, holds, skips or escalates it with one click. The desk records the person who clicked. This is beats 2, 4, 5 and 6.

## Allowed files

`agent/lib/card-actions.ts`, `agent/lib/slack-post.ts` (new), `agent/channels/slack.ts`, `tests/button-lane/**`, `tests/support/**` (new: the fake Slack and the request signer, shared with later packages).

In `agent/channels/slack.ts`, change only what the button lane needs. Leave `approvalChannel` and `botName` as they are.

## Read first (eve)

`channels/slack/index.mdx`; in `channels/slack/reference.mdx` the sections "Message hooks" (the paragraph on `onInteraction`), "Options", "Cards", "Slack API calls outside a handler" and "Point the channel at a different Slack API host"; and the types `SlackInteractionAction` and `SlackInteractionContext` in `node_modules/eve/dist/src/public/channels/slack/slackChannel.d.ts`.

## Build

Implement `handleCardAction`. For each `actionId`:

| Action | Do |
|---|---|
| `open` | `getCard`, then post `drawCard` as a new message in the same direct message |
| `decide` | `decideCard` with the button's `choiceId` and `version` |
| `hold`, `skip` | `actOnCard` |
| `escalate` | `actOnCard` with `reason_id` from `action.selectedOptionValue` |
| `edit` | Leave as "not built yet". P06 builds it |

After a write:
1. Fetch the card again and redraw the message the click came from (`chat.update` with `action.messageTs`). It now shows no controls, or what the person may still do.
2. Post `drawReceipt` in that message's thread.

Rules:
- **The actor** is `actorFromSlack(<workspace id>, action.user.id)`. Take the workspace id from the signed request through the context. Never from a button's value, and never from anything the model wrote.
- **Idempotency key:** `<actionId>:<cardId>:<version>:<user id>`.
- **Errors.** Catch `DeskProblem` and answer the person, only them, in the desk's words with `drawRefusal`:
  - `refused`, `unknown_actor`: show the message. Change nothing else.
  - `not_found`: say the card is no longer available to them, and remove the controls.
  - `stale`: fetch the card again, redraw it, and say it changed.
  - anything else, or a network failure: say Steve could not reach the desk and nothing was recorded. Leave the controls so the person can try again.
- A click Steve does not own returns `false` and does nothing.
- A button value that doesn't decode is ignored, with a log line that has no personal data.
- Put Slack calls in `agent/lib/slack-post.ts` (post a card, update a message, post in a thread, post only to one person), so `card-actions.ts` holds the logic and is easy to test.
- Log the action, the card id and the outcome. Never log a token, the item's text or a person's name.

## Tests

Build `tests/support/`:
- a **fake Slack**: a `fetch` function passed as `slackChannel({ api: { fetch } })` in a test build of the channel, or passed to the functions in `slack-post.ts`, that records every Web API call;
- a **signer** that builds a Slack `block_actions` request with a valid signature for a test signing secret.

Run the stand-in in-process (`createStandin`) with a fixed clock and an actor map for the fixture's people.

## Acceptance tests

- **Beat 2.** The reviewer opens `c-103` and decides with choice `a`. The desk has one receipt, with the reviewer as the actor. The card message is redrawn with no decide buttons. One receipt line is posted in its thread.
- **Beat 4.** The reviewer escalates `c-102` with `r-legal`. Then Steve restarts: build a fresh channel and fresh handlers, with the same stand-in still running. The Legal member opens `c-102`: the card shows the history note and decide buttons. The Legal member decides. The activity has two receipts, in order.
- **Beat 5, role.** The Legal member's click on a decide button for `c-101` (build the button value by hand) is refused. The message to them is the desk's. The desk has no new receipt.
- **Beat 5, visibility.** The reviewer's click to open `c-201` gets "no longer available", and nothing about the card is shown.
- **Beat 6.** After each write above, the thread has exactly one new line, equal to `receipt.summary`.
- **Attribution.** A request with a wrong signature is rejected before the handler runs. Two people clicking the same button on the same version: the first is recorded, the second gets `stale` and a redrawn card.
- **Double click.** The same click delivered twice records one receipt.
- **Desk down.** With the stand-in closed, the person is told nothing was recorded, and the controls stay.
- `pnpm run check` passes.

## Out of scope

The digest (P05). The Edit button's behaviour (P06). Any model call.
