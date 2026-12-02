# P03: Drawing

**Wave 1. Suggested model: GPT Sol (high, Fast). Kind: build.**

## Goal

Desk data becomes Slack cards, by pure functions that are tested without Slack.

## Allowed files

`agent/lib/cards.ts`, `tests/cards/**`.

You may read `agent/lib/card-actions.ts` for `CARD_ACTIONS` and `encodeCardRef`, and import them. Do not change that file.

## Read first (eve)

`channels/slack/reference.mdx`, the section "Cards", and the card builders exported from `eve/channels/slack` (`Card`, `CardText`, `Section`, `Fields`, `Field`, `Actions`, `Button`, `Select`, `SelectOption`, `Divider`).

## Build

Implement the four functions in `agent/lib/cards.ts`. Keep their names. Replace `card: unknown` with eve's card type. Each returns the card and a `fallbackText` (what a notification shows).

- **`drawDigest(digest, cards, now)`** (beat 1). A title such as "3 waiting for you", a line for urgent ones if any, and "the oldest has 40 minutes left" from the soonest `due_at`. Then one row per card: its title, its group, its time left, and an **Open** button (`CARD_ACTIONS.open`). At most 10 rows; if there are more, say how many more.
- **`drawCard(card, now)`** (beats 2 and 4). In this order: the `history_note` if there is one; the title and group; the item's text and author; why it matters; the time left; each drafted choice as its text with a button to decide on it (`CARD_ACTIONS.decide`, with `choiceId`); then a row with **Edit**, **Hold**, **Skip**, and an escalation select whose options are the card's reasons (`CARD_ACTIONS.escalate`).
  - Show a control only if `card.allowed` includes its action. With no allowed action, show the card with no controls and a line that says it is waiting on someone else.
  - A card in state `done` or `held` shows no controls.
- **`drawReceipt(receipt)`** (beat 6). One line: `receipt.summary` exactly as the desk wrote it. If `receipt.next` is set, add "Now with <display name>."
- **`drawRefusal(message)`** (beat 5). The desk's message exactly as written. No apology, no extra words.

Rules:
- Every button's `value` is `encodeCardRef({ cardId, version, choiceId? })`.
- Time left is written for a person: "40 minutes", "3 hours", "overdue by 10 minutes". Round down. Write a small `timeLeft(dueAt, now)` and export it.
- Few words. No emoji. Nothing about posts, brands or accounts: the words come from the desk's data.
- Text from the desk is data. Escape it so that it cannot become Slack markup or a mention (`<`, `>`, `&`, and `@channel`-style broadcasts).

## Acceptance tests

Use hand-built `Card`, `CardSummary`, `Digest` and `Receipt` values and a fixed `now`.

- A digest of 3 cards with one urgent and the soonest due in 40 minutes says so, has 3 Open buttons, and each button's value decodes to that card's id and version.
- A digest of 12 cards shows 10 rows and "2 more".
- A card with `allowed: ["decide","edit","hold","skip","escalate"]` and two choices has two decide buttons, Edit, Hold, Skip, and a select with the card's reasons.
- A card with `allowed: ["decide"]` has decide buttons only.
- A card with `allowed: []` has no controls and says it waits on someone else.
- A card with a `history_note` shows it first.
- `timeLeft` for 40 minutes, 3 hours, exactly now, and 10 minutes ago.
- Item text containing `<!channel>` and `<@U123>` comes out escaped.
- `fallbackText` is never empty.
- `drawRefusal("Only an approver can approve this.")` contains exactly that sentence.

## Out of scope

Posting anything. Handling clicks.
