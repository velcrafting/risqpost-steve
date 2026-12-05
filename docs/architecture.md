# Architecture

This document fixes the design. A builder implements inside it and does not redesign it. If something here is wrong, record that in `docs/decisions.md` and tell the steward; do not work around it.

Every eve fact below was checked against eve 1.6.1 (and the Edit form against 1.9.0, decision 77), either in its bundled documents (`node_modules/eve/docs/`) or its type definitions. The skeleton type-checks and builds.

## The parts

```text
Slack  <-->  Steve (an eve agent)  <-->  a desk (HTTP, the desk contract)
                                          - the stand-in, with made-up data
                                          - later, risqpost's engine behind an adapter
```

- **Steve** shows decisions in Slack and carries a person's answer back. He holds no state and no rule.
- **A desk** is one source of decisions. It owns everything that matters: who a person is, what they may see and do, which checks an edit must pass, where an escalation goes, and the record of what happened.
- **The desk contract** (`contract/desk.openapi.json`) is the only thing they share. It has seven operations.

## Rules that never bend

1. **People decide.** A write reaches the desk only after a person's click: a card button, or the Approve button on something the model proposed.
2. **Attribution, not impersonation.** Steve uses his own credential (`DESK_TOKEN`). Every per-person request also carries the actor, `slack:<team id>:<user id>`, taken from Slack's signed request. Steve never holds a person's token. One module builds the actor: `agent/lib/actor.ts`.
3. **The desk makes every rule.** Steve never checks a role, never runs a check, never picks who an escalation goes to. He shows what the desk allows (`card.allowed`) and reports what the desk refuses, in the desk's own words (`problem.message`).
4. **Steve keeps no state.** No database, no cache of cards, no memory of who was sent what. The one exception (decision 79, approved by the owner) is a card's *trail*: which Slack messages show it and who follows it, kept a week, never any card content. Everything needed to act on a click is in the click: the button's `value` holds the card id and version. A restart loses nothing.
5. **The core knows no subject.** Nothing outside `desks/` and the fixtures may mention posts, brands, accounts or risqpost. The word for what a card belongs to is `group`.
6. **Steve has no general tools.** `agent/agent.ts` sets `defaultTools: false`. Steve reads text written by strangers, so he holds only the desk.
7. **Least privilege in Slack.** The app asks for `app_mentions:read`, `chat:write`, `im:history` and `im:write`, and subscribes to `app_mention` and `message.im`. No `channels:history`, no `groups:history`, no file scopes. A new scope needs a decision record first.
8. **Made-up data only,** and no secret, in this repository.

## Two lanes

A person reaches Steve in two ways. They share the desk, the actor and the credential, and nothing else.

| | Button lane | Conversation lane |
|---|---|---|
| Starts with | A click on one of Steve's buttons, or the digest schedule | A direct message or a mention |
| Model call | None | Yes |
| Reaches the desk through | `agent/lib/desk-client.ts` | `agent/connections/desk.ts` (eve turns each operation into a tool) |
| Actor comes from | `action.user.id` and the workspace id on the click | `session.auth.current.principalId` |
| A write happens when | The person clicks | The person clicks Approve on eve's approval card |
| Used for | Digest, open a card, decide, hold, skip, escalate | Questions, and editing a reply |

Why two lanes: a click must be fast, cheap and exact, with nothing between the person and the record. Words need a model. Neither lane can write without a person's click.

### Button lane

- `agent/channels/slack.ts` passes every click to `handleCardAction` (`agent/lib/card-actions.ts`).
- Each button has an `actionId` from `CARD_ACTIONS` and a `value` from `encodeCardRef`.
- The handler builds the actor, calls the desk, then redraws the message the click came from (`action.messageTs` with `chat.update`) and posts the receipt in that thread.
- The idempotency key for a click is `<actionId>:<cardId>:<version>:<user id>`. A double click records once.
- A `stale` answer means the card changed: fetch it again and redraw.

### Conversation lane

- eve gives each Slack person their own identity, and by default only the person whose message led to an approval can answer it. Keep that default.
- The connection hides two inputs from the model and fills them itself: the actor and the idempotency key (`toolCall.providedArguments`; the key is eve's `callId`, which stays the same on a retry).
- `desk__decideCard` and `desk__actOnCard` always ask for approval. Reads never do.
- `approvalChannel` sends the approval to the person's direct message.

### Editing a reply (beat 3)

eve has no hook for a custom modal's submission: `view_submission` reaches only eve's own question and approval controls. So an edit runs in the conversation lane:

1. The person clicks **Edit**. The button lane starts a model turn in the card's thread with `ctx.send(...)`, carrying the card id and the person's identity.
2. Steve asks for the new wording with eve's question control. Its **Type your answer** button opens a modal. A plain reply in the thread works too.
3. Steve calls `desk__checkEdit`. If a check fails, he says which one, in the desk's words, and asks again.
4. When the checks pass, Steve proposes `desk__decideCard` with the text. The person approves.

**Steve's own Edit form (map P14, decisions 70 and 77).** eve hands the form's submit and cancel to the Slack channel's `onView` hook, after checking Slack's signature. In a DM, **Edit** opens a form with the first drafted answer. On submit Steve calls `checkEdit`, shows any failed check in the form in the desk's words, and calls `decideCard` with the text only when every check passes. The submit is the person's approval. No model runs. Without the form, or outside a DM, the conversation lane above takes the edit.

### The digest (beat 1)

`agent/schedules/digest.ts` runs on a cron and calls `sendDigests`: one `listDigests` call, then for each actor one `listWaiting` call and one direct message. No model. The desk decides who has something waiting; Steve never keeps a list of people.

### Rooms (decision 80)

The desk's optional `listRooms` names rooms, their members and managers, and the cards routed to each. `agent/lib/rooms.ts` creates a room as a private channel only when a manager clicks **Set up rooms** under `/steve rooms`, and finds it again by name. A card goes into a room whole only if `getCard` succeeds for every person in the channel; otherwise the room gets a locked line. Room cards have no Approve: **Open in my DM** and **Why it matters** act for the person who clicks. Room messages are trail places, so they redraw on `card.changed` with the check run again. The digest run and each change put newly routed cards in; report rooms get the desk's counts.

### The agent panel and more workspaces (decision 81)

`agent/lib/assistant.ts` answers `app_home_opened` for the Messages tab (and the older `assistant_thread_started`) with the person's count from `listWaiting` and four suggested prompts; no model runs until the person sends one. `agent/lib/workspaces.ts` picks the bot token by team (`SLACK_BOT_TOKEN_<team>`, else `SLACK_BOT_TOKEN`) and accepts a Slack signature from any configured app's signing secret, so a second workspace runs its own app against the same deployment.

### Drafting from the open conversation (decision 82)

A direct message from the agent panel names the conversation the person has open. `agent/lib/viewed-context.ts` checks the ids and gives the turn guidance. The `read_conversation` tool (`agent/tools/`) reads that private channel or thread for the person, after checking they belong to it (`groups:history`). The model files the agreed wording with the desk's `proposeDraft`, or adds wording to an existing card with `suggestEdit`; both need the person's approval. The desk checks and routes the draft. When a decision finishes a card with `reply_to`, the receipt's `reply` tells Steve what to send in that thread, and `finishSettle` sends it once, naming the approver.

Hold, Skip and Decline ask the person why before anything goes to the desk (decision 83). In the button lane, `agent/lib/reason-form.ts` opens a Slack form with the card's reasons for that action and a note; the person's submit is the approval, and the form files `actOnCard` with their `reason_id` and `note`. In the conversation lane the model asks with `ask_question`. Steve offers Undo only while a receipt's `undo_until` is set and ahead.

## Where things live

| Path | What it is | Who writes it |
|---|---|---|
| `contract/desk.openapi.json` | The desk contract. The source of truth | Fixed. A change needs the lead |
| `agent/agent.ts` | Model and runtime settings | Fixed, except the model name |
| `agent/instructions.md` | Steve's voice and limits | P06 |
| `agent/channels/slack.ts` | The Slack channel | P04, then P06 |
| `agent/connections/desk.ts` | The desk as model tools | Fixed |
| `agent/schedules/digest.ts` | The digest cron | P05 |
| `agent/lib/actor.ts`, `config.ts` | The actor and settings | Fixed |
| `agent/lib/desk-types.ts` | Contract types | P01 (generated) |
| `agent/lib/desk-client.ts` | The desk for the button lane | Fixed |
| `agent/lib/cards.ts` | Drawing | P03 |
| `agent/lib/card-actions.ts` | Click handling | P04 |
| `agent/lib/digest.ts` | Sending digests | P05 |
| `standin/` | The stand-in desk server | P02 |
| `desks/<name>/fixtures/desk.json` | A desk's made-up data | Fixed for risqpost; P07 adds invoices |
| `tests/` | Tests, one folder per package | Each package |
| `evals/` | eve evals for the conversation lane | P06 |

## The stand-in desk

A small Node server (`node:http`, no framework, no dependency) that serves the contract from one fixture file. It keeps state in memory; a restart resets it.

Settings:
- `STANDIN_FIXTURE`: the fixture file. Default `desks/risqpost/fixtures/desk.json`.
- `STANDIN_PORT`: default `8787`.
- `DESK_TOKEN`: the bearer token it accepts.
- `standin/actors.local.json` (not in git): maps real Slack actors to fixture people, as `{ "slack:T…:U…": "p-reviewer" }`.

Rules. These are the stand-in's rules, written down so that tests have expected results. Steve knows none of them.

| Rule | Behaviour |
|---|---|
| Identity | An actor not in the map gets `403 unknown_actor` |
| Visibility | A person sees a card if the card waits on them, or its group's `visible_to` is `"all"` or lists them. Otherwise `404 not_found`, the same as a card that doesn't exist |
| Waiting | `listWaiting` returns cards in state `waiting` or `awaiting_approval` whose `waiting_on` is that person, urgent first, then soonest due |
| Allowed | `decide` and `edit` if the person is in the group's `deciders` and the card waits on them; `hold`, `skip` the same; `escalate` the same and only if the group has reasons |
| Decide, no second approval | State `done`, outcome `done` |
| Decide, second approval, by a non-approver | State `awaiting_approval`, outcome `awaiting_approval`, now waits on the group's first approver, `history_note` says who sent it |
| Decide, second approval, by an approver | State `done`, outcome `done` |
| Decide with `text` | Runs the group's checks first. Any failure is `422 checks_failed` with every result |
| Checks | `max_length`: fails over `limit` characters. `banned_phrase`: fails if the text contains a phrase, ignoring case |
| Hold | State `held`, outcome `held`, leaves the waiting list |
| Skip | State `done`, outcome `skipped` |
| Escalate | Needs a `reason_id` from the group, else `422 invalid_reason`. Now waits on the reason's `to` person, who gains `decide`, `hold` and `skip` on it. `history_note` says who escalated and the reason's label |
| A write the person may not make | `403 refused`, with a message that names the role needed |
| Version | Starts at `"1"`, goes up by one on every write. A write with an old version is `409 stale` |
| Idempotency | The same key and body returns the first receipt. The same key with another body is `422 invalid_request` |
| Due time | `due_at` is the server's start time plus the card's `due_in_minutes`, so the demo is always current |
| Receipt summary | `"<display name> <did what> · <HH:MM>"`, for example `"Priya Nair approved the reply · 14:02"` |
| Digests | One entry per person with at least one waiting card |

## Testing

- **Unit and stand-in tests** use `node:test`, run TypeScript directly (Node 24 or newer strips types), and need no network.
- **Slack is faked.** `slackChannel({ api: { fetch } })` sends all Slack traffic to a function, so a test captures what Steve posts. Inbound requests are signed with a test signing secret.
- **The model is not called in tests.** The conversation lane is covered by eve evals with tool stubs (`node_modules/eve/docs/evals/`). Evals that need a real model are run by the owner, not in `pnpm run check`.
- Expected results come from this document, the contract and the fixtures. Never from the code's own output.

## Running it for real

Three things only the owner can supply: a model credential, a Slack app in a workspace, and a public URL for Slack to reach (a tunnel to `eve dev`, or a deployment). `docs/plan/owner-checklist.md` lists them.

## Later, not now

- **Several desks at once.** One deployment serves one desk (`DESK_URL`). eve extensions (`node_modules/eve/docs/extensions/index.md`) are the route to shipping a desk as its own package.
- **risqpost's engine.** It needs an adapter that serves this contract, and an API that accepts an attributed person. Both are tracked in the risqpost repository.
- **Re-raising a card near its due time, and alerts that break quiet hours.**
