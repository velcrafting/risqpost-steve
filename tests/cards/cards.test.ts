import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_ACTIONS, decodeCardRef } from "../../agent/lib/card-actions.ts";
import {
  drawCard, drawDigest, drawReceipt, drawRefusal, timeLeft, toSlackMessage, type Drawn,
} from "../../agent/lib/cards.ts";
import type { Card, CardSummary, Digest, Receipt } from "../../agent/lib/desk-types.ts";

const now = new Date("2026-12-02T12:00:00Z");
const digest: Digest = { actor: "slack:TTEST:UTEST", waiting: 3, urgent: 1 };
const summaries: CardSummary[] = [
  { id: "c-1", version: "2", title: "Check the quote", group: "Workshop", priority: "urgent", due_at: "2026-12-02T14:00:00Z" },
  { id: "c-2", version: "4", title: "Confirm the delivery", group: "Supplies", priority: "normal", due_at: "2026-12-02T12:40:00Z" },
  { id: "c-3", version: "1", title: "Review the estimate", group: "Tools", priority: "normal", due_at: "2026-12-02T15:00:00Z" },
];
const card: Card = {
  ...summaries[0],
  state: "waiting",
  item: { text: "Can we use the shorter lead time?", author: "Requester Q" },
  why: "The updated estimate needs a decision.",
  choices: [
    { id: "a", text: "Accept the estimate." },
    { id: "b", text: "Ask for a revised estimate." },
  ],
  allowed: ["decide", "edit", "hold", "skip", "escalate"],
  escalation_reasons: [
    { id: "r-budget", label: "Budget review" },
    { id: "r-schedule", label: "Schedule review" },
  ],
};
const receipt: Receipt = {
  id: "r-1",
  card_id: "c-1",
  action: "decide",
  outcome: "done",
  actor: { id: "p-q", display_name: "Reviewer Q" },
  at: "2026-12-02T12:00:00Z",
  summary: "Reviewer Q approved the estimate · 12:00",
};

function lines(drawn: Drawn) {
  return toSlackMessage(drawn).blocks.flatMap(block => (
    block.type === "section" || block.type === "header" ? [(block.text as { text: string }).text] : []
  ));
}

function controls(drawn: Drawn) {
  return drawn.card.children.flatMap(child => child.type === "actions" ? child.children : []);
}

test("digest shows the count, urgency, earliest due time and a versioned Open per card", () => {
  const drawn = drawDigest(digest, summaries, now);
  assert.deepEqual(lines(drawn), [
    "3 waiting for you",
    "1 urgent",
    "The oldest has 40 minutes left",
    "Check the quote\nWorkshop · 2 hours left",
    "Confirm the delivery\nSupplies · 40 minutes left",
    "Review the estimate\nTools · 3 hours left",
  ]);
  assert.equal(drawn.fallbackText, "3 waiting for you\n1 urgent\nThe oldest has 40 minutes left");
  const buttons = controls(drawn).filter(control => control.type === "button");
  assert.equal(buttons.length, 3);
  for (const [index, button] of buttons.entries()) {
    assert.equal(button.id, CARD_ACTIONS.open);
    assert.equal(button.label, "Open");
    assert.deepEqual(decodeCardRef(button.value), {
      cardId: summaries[index].id, version: summaries[index].version,
    });
  }
});

test("digest caps the rows at ten and counts the rest, including the earliest deadline beyond the cap", () => {
  const cards = Array.from({ length: 12 }, (_, index): CardSummary => ({
    ...summaries[0], id: `c-${index}`, due_at: null,
  }));
  cards[11].due_at = "2026-12-02T11:50:00Z";
  const drawn = drawDigest({ ...digest, waiting: 12, urgent: 0 }, cards, now);
  assert.equal(controls(drawn).length, 10);
  assert.equal(lines(drawn).length, 13);
  assert.equal(lines(drawn).at(-1), "2 more");
  assert.equal(lines(drawn)[1], "The oldest is overdue by 10 minutes");
  assert.match(lines(drawn)[2], /No deadline$/);
});

test("card puts the handoff first, then the item, reason, deadline, drafts and allowed controls", () => {
  const drawn = drawCard({ ...card, history_note: "Sent for a second review." }, now);
  assert.deepEqual(lines(drawn), [
    "Sent for a second review.",
    "Check the quote\nWorkshop",
    "Can we use the shorter lead time?\nRequester Q",
    "The updated estimate needs a decision.",
    "2 hours left",
    "Accept the estimate.",
    "Ask for a revised estimate.",
  ]);
  const actions = controls(drawn);
  assert.deepEqual(actions.map(action => action.id), [
    CARD_ACTIONS.decide, CARD_ACTIONS.decide, CARD_ACTIONS.edit, CARD_ACTIONS.hold,
    CARD_ACTIONS.skip, CARD_ACTIONS.escalate,
  ]);
  const buttons = actions.filter(action => action.type === "button");
  assert.deepEqual(buttons.slice(2).map(button => button.label), ["Edit", "Hold", "Skip"]);
  assert.deepEqual(buttons.map(button => decodeCardRef(button.value)), [
    { cardId: "c-1", version: "2", choiceId: "a" },
    { cardId: "c-1", version: "2", choiceId: "b" },
    { cardId: "c-1", version: "2" },
    { cardId: "c-1", version: "2" },
    { cardId: "c-1", version: "2" },
  ]);
  assert.equal(drawn.fallbackText, "Check the quote\nWorkshop");
});

test("escalation by itself carries a reason, the card and its version in each Slack option", () => {
  const drawn = drawCard({ ...card, allowed: ["escalate"] }, now);
  const rows = toSlackMessage(drawn).blocks.filter(block => block.type === "actions");
  assert.deepEqual(rows, [{
    type: "actions",
    elements: [{
      action_id: CARD_ACTIONS.escalate,
      type: "static_select",
      placeholder: { type: "plain_text", text: "Escalate", emoji: true },
      options: [
        { text: { type: "plain_text", text: "Budget review" }, value: '{"cardId":"c-1","version":"2","reasonId":"r-budget"}' },
        { text: { type: "plain_text", text: "Schedule review" }, value: '{"cardId":"c-1","version":"2","reasonId":"r-schedule"}' },
      ],
    }],
  }]);
});

test("only allowed controls show on waiting cards and no controls show on terminal cards", () => {
  const decideOnly = drawCard({ ...card, allowed: ["decide"] }, now);
  assert.deepEqual(controls(decideOnly).map(control => control.id), [CARD_ACTIONS.decide, CARD_ACTIONS.decide]);

  const waiting = drawCard({ ...card, allowed: [] }, now);
  assert.deepEqual(controls(waiting), []);
  assert.equal(lines(waiting).at(-1), "Waiting on someone else.");

  for (const state of ["done", "held"] as const) {
    const settled = drawCard({ ...card, state }, now);
    assert.deepEqual(controls(settled), []);
    assert.doesNotMatch(lines(settled).join("\n"), /Waiting on someone else/);
  }
});

test("time left rounds down to whole minutes or hours and distinguishes now and overdue", () => {
  assert.equal(timeLeft("2026-12-02T12:40:59Z", now), "40 minutes");
  assert.equal(timeLeft("2026-12-02T15:59:59Z", now), "3 hours");
  assert.equal(timeLeft("2026-12-02T12:00:00Z", now), "due now");
  assert.equal(timeLeft("2026-12-02T11:49:01Z", now), "overdue by 10 minutes");
});

test("desk text is escaped and sent as plain text in sections and notifications", () => {
  const drawn = drawCard({
    ...card,
    title: "Quote <A> & <B>",
    item: { text: "<!channel> <@U123> @here @everyone @CHANNEL & *urgent*" },
  }, now);
  const message = toSlackMessage(drawn);
  assert.deepEqual(message.blocks[1].text, {
    type: "plain_text",
    text: "&lt;!channel&gt; &lt;@U123&gt; @\u200bhere @\u200beveryone @\u200bCHANNEL &amp; *urgent*",
  });
  assert.equal(message.mrkdwn, false);
  assert.equal(message.text, "Quote &lt;A&gt; &amp; &lt;B&gt;\nWorkshop");
});

test("receipts and refusals keep the desk's wording", () => {
  const drawn = drawReceipt(receipt);
  assert.deepEqual(lines(drawn), ["Reviewer Q approved the estimate · 12:00"]);
  assert.equal(drawn.fallbackText, receipt.summary);

  const passedOn = drawReceipt({ ...receipt, next: { id: "p-r", display_name: "Reviewer R" } });
  assert.deepEqual(lines(passedOn), [receipt.summary, "Now with Reviewer R."]);
  assert.equal(passedOn.fallbackText, `${receipt.summary}\nNow with Reviewer R.`);

  const message = "Only an approver can approve this.";
  const refused = drawRefusal(message);
  assert.deepEqual(lines(refused), [message]);
  assert.equal(refused.fallbackText, message);
});

test("notifications stay nonempty when the desk supplies blank text", () => {
  assert.ok(drawCard({ ...card, title: " ", group: "" }, now).fallbackText.trim());
  assert.ok(drawReceipt({ ...receipt, summary: "" }).fallbackText.trim());
  assert.ok(drawRefusal("").fallbackText.trim());
});
