import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_ACTIONS, decodeCardRef, decodeMoreRef } from "../../agent/lib/card-actions.ts";
import {
  drawActivity, drawCard, drawMoreMenu, drawDigest, drawEscalationPicker, drawReceipt, drawRefusal, drawSettled, drawWhy, settledLine, timeLeft, toSlackMessage, type Drawn,
} from "../../agent/lib/cards.ts";
import { blockControls, blockLines } from "../support/blocks.ts";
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
  return blockLines(toSlackMessage(drawn).blocks);
}

function controls(drawn: Drawn) {
  return blockControls(drawn.blocks);
}

const token = (seconds: number, utc: string) =>
  `<!date^${seconds}^{date_short_pretty} at {time}|2 Dec, ${utc} UTC>, in your local time`;

// A table date cell, as the test reader shows it: the timestamp and the UTC fallback.
const dateCell = (seconds: number, utc: string) => `<date ${seconds}|2 Dec, ${utc} UTC>`;

test("digest: N waiting for you, a native table, urgent first, local-time deadlines and Open by row", () => {
  const drawn = drawDigest(digest, summaries, now);
  assert.deepEqual(drawn.blocks.map(block => block.type), ["section", "context", "table", "actions"]);
  assert.deepEqual(lines(drawn), [
    "*3 waiting for you*",
    "🔴 1 urgent · The oldest is due " + token(1796215200, "12:40"),
    "# | Decision | Due, in your local time | Group",
    "1 | 🔴 Check the quote | " + dateCell(1796220000, "14:00") + " | Workshop",
    "2 | Confirm the delivery | " + dateCell(1796215200, "12:40") + " | Supplies",
    "3 | Review the estimate | " + dateCell(1796223600, "15:00") + " | Tools",
  ]);
  assert.equal(drawn.fallbackText, "3 waiting for you\n1 urgent\nThe oldest is due 2 Dec, 12:40 UTC");
  const buttons = blockControls(drawn.blocks);
  assert.deepEqual(buttons.map(button => [button.action_id, button.text?.text]), [
    [CARD_ACTIONS.open + ".1", "Open 1"], [CARD_ACTIONS.open + ".2", "Open 2"], [CARD_ACTIONS.open + ".3", "Open 3"],
  ]);
  for (const [index, button] of buttons.entries()) {
    assert.deepEqual(decodeCardRef(button.value), { cardId: summaries[index].id, version: summaries[index].version });
  }
});

test("digest lists urgent cards first, whatever order the desk sent", () => {
  const drawn = drawDigest(digest, [summaries[1], summaries[2], summaries[0]], now);
  assert.deepEqual(lines(drawn).slice(3).map(row => row.split(" | ")[1]),
    ["🔴 Check the quote", "Confirm the delivery", "Review the estimate"]);
});

test("digest caps the rows at ten and counts the rest, including the earliest deadline beyond the cap", () => {
  const cards = Array.from({ length: 12 }, (_, index): CardSummary => ({
    ...summaries[0], id: `c-${index}`, due_at: null,
  }));
  cards[11].due_at = "2026-12-02T11:50:00Z";
  const drawn = drawDigest({ ...digest, waiting: 12, urgent: 0 }, cards, now);
  assert.equal(blockControls(drawn.blocks).length, 10);
  assert.equal(lines(drawn).at(-1), "2 more");
  assert.equal(lines(drawn)[1], "The oldest was due <!date^1796212200^{date_short_pretty} at {time}|2 Dec, 11:50 UTC>, in your local time");
  assert.match(lines(drawn)[3], /^1 \| 🔴 Check the quote \| No deadline \| Workshop$/);
});

test("an overdue deadline in the table says so before the local time", () => {
  const drawn = drawDigest(digest, [{ ...summaries[1], due_at: "2026-12-02T11:50:00Z" }], now);
  assert.equal(lines(drawn)[3], "1 | Confirm the delivery | Overdue, was " + dateCell(1796212200, "11:50") + " | Supplies");
});

// 2026-12-02T14:00:00Z is 1796220000 seconds after the epoch.
const dueToken = "<!date^1796220000^{date_short_pretty} at {time}|2 Dec, 14:00 UTC>, in your local time";

test("a card with two choices: the item as a native card with More and Edit, then one native card per answer with its Approve", () => {
  const drawn = drawCard(card, now);
  const message = toSlackMessage(drawn);
  assert.deepEqual(message.blocks.map(block => block.type), ["card", "card", "card"]);
  assert.deepEqual(blockLines(message.blocks), [
    "Check the quote",
    "🔴 Urgent · Due " + dueToken,
    "> Can we use the shorter lead time?\n— _Requester Q_",
    "1 · Answer 1",
    "Accept the estimate.",
    "2 · Answer 2",
    "Ask for a revised estimate.",
  ]);
  assert.doesNotMatch(JSON.stringify(message.blocks), /Workshop/);
  // Each answer card holds only its own Approve.
  const perBlock = message.blocks.map(block => blockControls([block]).map(control => control.action_id));
  assert.deepEqual(perBlock, [[CARD_ACTIONS.menu, CARD_ACTIONS.edit], [CARD_ACTIONS.decide], [CARD_ACTIONS.decide + ".2"]]);

  const row = blockControls(message.blocks);
  assert.equal(row[2].style, "primary");
  assert.equal(row[3].style, undefined);
  assert.deepEqual(row.map(control => decodeCardRef(control.value)), [
    { cardId: "c-1", version: "2" },
    { cardId: "c-1", version: "2" },
    { cardId: "c-1", version: "2", choiceId: "a" },
    { cardId: "c-1", version: "2", choiceId: "b" },
  ]);
  // Approve asks once before it files.
  assert.ok(row[2].confirm && row[3].confirm);
  assert.match(JSON.stringify(row[3].confirm), /Ask for a revised estimate/);
  assert.equal(drawn.fallbackText, "Check the quote\nUrgent · Due 2 Dec, 14:00 UTC");

  // An answer's short name is its card's title.
  const labelled = drawCard({ ...card, choices: [{ id: "a", label: "Accept", text: "Accept the estimate." }, card.choices[1]] }, now);
  assert.equal(blockLines(labelled.blocks)[3], "1 · Accept");
});

test("in the table fallback, an answer's short name gets its own bold column, apart from the wording", () => {
  const choices = [{ id: "a", label: "Accept", text: "Accept the estimate." }, card.choices[1]];
  const labelled = drawCard({ ...card, choices, item: { text: "x".repeat(200) } }, now);
  const table = labelled.blocks.find(block => block.type === "table") as unknown as
    { rows: { type: string; text?: string; elements: { elements: { text: string; style?: unknown }[] }[] }[][] };
  assert.deepEqual(blockLines([table as never]), [
    "# | Answer | Wording",
    "1 | Accept | Accept the estimate.",
    "2 | — | Ask for a revised estimate.",
  ]);
  assert.deepEqual(table.rows[1][1].elements[0].elements[0].style, { bold: true });
  assert.equal(table.rows[1][2].elements[0].elements[0].style, undefined);
});

test("every time on a card is a local-time token followed by ', in your local time'", () => {
  const normal = drawCard({ ...card, priority: "normal" }, now);
  assert.equal(blockLines(normal.blocks)[1], "Due " + dueToken);
  const late = drawCard({ ...card, priority: "normal" }, new Date("2026-12-02T15:00:00Z"));
  assert.equal(blockLines(late.blocks)[1], "Overdue, was due " + dueToken);
  assert.match(late.fallbackText, /Was due 2 Dec, 14:00 UTC$/);
  const none = drawCard({ ...card, priority: "normal", due_at: null }, now);
  assert.equal(blockLines(none.blocks)[1], "No deadline");
  for (const drawn of [normal, late]) {
    const tokens = JSON.stringify(drawn.blocks).match(/<!date\^[^>]+>(, in your local time)?/g) ?? [];
    assert.ok(tokens.length > 0 && tokens.every(token => token.endsWith(", in your local time")));
  }
});

test("a hand-off note is the header's quiet line, and View original appears only for an https link", () => {
  const drawn = drawCard({ ...card, history_note: "Sent for a second review." }, now);
  assert.equal(blockLines(drawn.blocks)[3], "Sent for a second review.");
  const linked = drawMoreMenu({ ...card, item: { ...card.item, link: "https://desk.invalid/c-1" } }, "1.2");
  const original = blockControls(linked.blocks).find(button => button.text?.text === "View original");
  assert.equal(original?.url, "https://desk.invalid/c-1");
  const unsafe = drawMoreMenu({ ...card, item: { ...card.item, link: "javascript:alert(1)" } }, "1.2");
  assert.ok(!JSON.stringify(unsafe.blocks).includes("View original"));
});

test("escalation reasons are picked privately, each option carrying the card, version, reason and card message", () => {
  const drawn = drawEscalationPicker(card, "1796220120.000001");
  const [select] = blockControls(drawn.blocks);
  assert.equal(select.action_id, CARD_ACTIONS.escalate);
  assert.equal(select.type, "static_select");
  assert.deepEqual(select.options!.map(option => [option.text.text, decodeCardRef(option.value)]), [
    ["Budget review", { cardId: "c-1", version: "2", reasonId: "r-budget", cardTs: "1796220120.000001" }],
    ["Schedule review", { cardId: "c-1", version: "2", reasonId: "r-schedule", cardTs: "1796220120.000001" }],
  ]);
});

test("only allowed controls show on waiting cards and no controls show on terminal cards", () => {
  const decideOnly = drawCard({ ...card, allowed: ["decide"] }, now);
  const decideRow = blockControls(decideOnly.blocks);
  assert.deepEqual(decideRow.map(control => control.action_id),
    [CARD_ACTIONS.menu, CARD_ACTIONS.decide, CARD_ACTIONS.decide + ".2"]);

  const waiting = drawCard({ ...card, allowed: [] }, now);
  assert.deepEqual(blockControls(waiting.blocks).map(control => control.action_id), [CARD_ACTIONS.menu]);
  assert.equal(blockLines(waiting.blocks)[3], "Waiting on someone else.");

  for (const [state, line] of [["done", "✅ Done · Check the quote"], ["held", "⏸️ Held · Check the quote"]] as const) {
    const settled = drawCard({ ...card, state }, now);
    assert.deepEqual(blockLines(settled.blocks), [line]);
    assert.equal(settled.blocks.length, 1);
    const button = settled.blocks[0].accessory as { action_id: string; text: { text: string } };
    assert.deepEqual([button.action_id, button.text.text], [CARD_ACTIONS.receipt, "View receipt"]);
  }
});

test("a settled card shrinks to one line that says what this person did", () => {
  const next = { id: "p-r", display_name: "Reviewer R" };
  assert.equal(settledLine(receipt, 1), "✅ Approved 1 by you");
  assert.equal(settledLine({ ...receipt, outcome: "awaiting_approval", next }, 2),
    "📨 Approved 2 by you · sent for a second approval · now with Reviewer R");
  assert.equal(settledLine({ ...receipt, action: "hold", outcome: "held" }), "⏸️ Held by you");
  assert.equal(settledLine({ ...receipt, action: "skip", outcome: "skipped" }), "⏭️ Skipped by you");
  assert.equal(settledLine({ ...receipt, action: "escalate", outcome: "escalated", next }), "↗️ Escalated by you · now with Reviewer R");
  const drawn = drawSettled({ id: "c-1", version: "3", title: "Check the quote", state: "done" }, "✅ Approved 1 by you");
  assert.deepEqual(blockLines(drawn.blocks), ["✅ Approved 1 by you · Check the quote"]);
  assert.deepEqual(decodeCardRef((drawn.blocks[0].accessory as { value: string }).value), { cardId: "c-1", version: "3" });
});

test("the receipt view lists the desk's lines, privately", () => {
  assert.deepEqual(blockLines(drawActivity([receipt]).blocks), ["Receipt\nReviewer Q approved the estimate · 12:00"]);
  assert.deepEqual(blockLines(drawActivity([]).blocks), ["Receipt\nNothing recorded yet."]);
});

test("why it matters is shown in the desk's words", () => {
  assert.deepEqual(blockLines(drawWhy(card).blocks), ["Why it matters\nThe updated estimate needs a decision."]);
});

test("time left rounds down to whole minutes or hours and distinguishes now and overdue", () => {
  assert.equal(timeLeft("2026-12-02T12:40:59Z", now), "40 minutes");
  assert.equal(timeLeft("2026-12-02T15:59:59Z", now), "3 hours");
  assert.equal(timeLeft("2026-12-02T12:00:00Z", now), "due now");
  assert.equal(timeLeft("2026-12-02T11:49:01Z", now), "overdue by 10 minutes");
});

test("desk text stays literal in plain text and rich text, and escaped in mrkdwn", () => {
  const item = { text: "<!channel> <@U123> @here @everyone @CHANNEL & *urgent*" };
  const drawn = drawCard({ ...card, title: "Quote <A> & <B>", item, history_note: "<!here> moved by *someone*" }, now);
  const message = toSlackMessage(drawn);
  // The title is plain text, shown as written.
  assert.equal(blockLines(message.blocks)[0], "Quote <A> & <B>");
  assert.equal(blockLines(message.blocks)[2],
    "> &lt;!channel&gt; &lt;@U123&gt; @\u200bhere @\u200beveryone @\u200bCHANNEL &amp; *urgent*");
  assert.equal(blockLines(message.blocks)[3], "&lt;!here&gt; moved by *someone*");
  assert.equal(message.mrkdwn, false);
  assert.equal(message.text, "Quote &lt;A&gt; &amp; &lt;B&gt;\nUrgent · Due 2 Dec, 14:00 UTC");
  // No desk text reaches a mrkdwn field unescaped.
  const header = message.blocks[0] as Record<string, { type: string; text: string }>;
  for (const part of ["subtitle", "body", "subtext"]) {
    assert.equal(header[part].type, "mrkdwn");
    assert.doesNotMatch(header[part].text.replace(/<!date\^[^>]+>/g, ""), /<|>(?! )/);
  }

  // Text too long for the native card keeps the rich-text header, which shows it literally.
  const long = drawCard({ ...card, item: { text: item.text + " " + "x".repeat(200) } }, now);
  assert.equal(long.blocks[0].type, "rich_text");
  assert.ok(blockLines(long.blocks)[2].startsWith("<!channel> <@U123> @\u200bhere @\u200beveryone @\u200bCHANNEL & *urgent*"));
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

const single: Card = {
  ...card,
  item: { text: "Can we use the shorter lead time?\nThe <supplier> agreed.", author: "Requester Q", link: "https://desk.example/items/1" },
  choices: [{ id: "a", text: "Accept the *estimate*." }],
};

test("a card with one choice that fits uses Slack's native card: More, Edit and Approve 1", () => {
  const drawn = drawCard(single, now);
  assert.deepEqual(drawn.blocks.map(block => block.type), ["card"]);
  assert.deepEqual(blockLines(drawn.blocks), [
    "Check the quote",
    "🔴 Urgent · Due " + dueToken,
    // Desk text is escaped in mrkdwn, and every line stays inside the quote.
    "> Can we use the shorter lead time?\n> The &lt;supplier&gt; agreed.\n— _Requester Q_",
    "1. Accept the *estimate*.",
  ]);
  const native = drawn.blocks[0] as unknown as { title: { type: string } };
  assert.equal(native.title.type, "plain_text");
  const buttons = blockControls(drawn.blocks);
  assert.deepEqual(buttons.map(button => [button.action_id, button.text?.text, button.style]), [
    [CARD_ACTIONS.menu, "More", undefined],
    [CARD_ACTIONS.edit, "Edit", undefined],
    [CARD_ACTIONS.decide, "Approve 1", "primary"],
  ]);
  assert.ok(buttons[2].confirm, "Approve asks once before it files");
  assert.deepEqual(decodeCardRef(buttons[2].value), { cardId: "c-1", version: "2", choiceId: "a" });
  assert.equal(drawn.fallbackText, "Check the quote\nUrgent · Due 2 Dec, 14:00 UTC");
});

test("every control in a card's button row has its own action ID, as Slack requires", () => {
  for (const drawn of [drawCard(card, now), drawCard(single, now), drawMoreMenu(single, "1.2")]) {
    const ids = blockControls(drawn.blocks).map(control => control.action_id);
    assert.equal(new Set(ids).size, ids.length, ids.join(", "));
  }
});

test("answers too long for a native card, or an item too long for one, fall back to a table of answers", () => {
  assert.deepEqual(drawCard(card, now).blocks.map(block => block.type), ["card", "card", "card"]);
  const longAnswer = { ...card, choices: [card.choices[0], { id: "b", text: "y".repeat(201) }] };
  assert.deepEqual(drawCard(longAnswer, now).blocks.map(block => block.type), ["card", "table", "actions"]);
  const long = { ...single, item: { ...single.item, text: "x".repeat(200) } };
  assert.deepEqual(drawCard(long, now).blocks.map(block => block.type), ["rich_text", "context", "rich_text", "table", "actions"]);
});

test("a native card only someone else can act on says so and offers only More", () => {
  const drawn = drawCard({ ...single, allowed: [] }, now);
  assert.equal(blockLines(drawn.blocks).at(-1), "1. Accept the *estimate*.\nWaiting on someone else.");
  assert.deepEqual(blockControls(drawn.blocks).map(button => button.action_id), [CARD_ACTIONS.menu]);
});

test("More opens a private menu of the card's other actions, each naming the card message", () => {
  const drawn = drawMoreMenu(single, "1796220000.000100");
  const buttons = blockControls(drawn.blocks);
  assert.deepEqual(buttons.map(button => button.text?.text),
    ["Why it matters", "View original", "Hold", "Skip", "Escalate…"]);
  assert.equal(buttons[1].url, "https://desk.example/items/1");
  for (const button of buttons) {
    const ref = decodeMoreRef(button.value)!;
    assert.equal(ref.cardTs, "1796220000.000100");
    assert.ok(button.action_id.startsWith(CARD_ACTIONS.more + "."));
  }
  const limited = blockControls(drawMoreMenu({ ...single, allowed: ["hold"], item: { ...single.item, link: null } }, "1.2").blocks);
  assert.deepEqual(limited.map(button => button.text?.text), ["Why it matters", "Hold"]);
});

test("the desk's details become digest columns, by name, in the order first seen, three at most", () => {
  const withDetails: CardSummary[] = [
    { ...summaries[0], details: [{ name: "Team", value: "Bench" }, { name: "Need", value: "Quote" }] },
    { ...summaries[1], details: [{ name: "Need", value: "Delivery" }, { name: "Site", value: "North" }, { name: "Shift", value: "Late" }] },
    summaries[2],
  ];
  const rows = lines(drawDigest(digest, withDetails, now)).slice(2);
  assert.equal(rows[0], "# | Decision | Due, in your local time | Group | Team | Need | Site");
  assert.match(rows[1], /\| Workshop \| Bench \| Quote \| —$/);
  assert.match(rows[2], /\| Supplies \| — \| Delivery \| North$/);
  assert.match(rows[3], /\| Tools \| — \| — \| —$/);
  // No details, no extra columns.
  assert.equal(lines(drawDigest(digest, summaries, now))[2], "# | Decision | Due, in your local time | Group");
});

test("a card shows the desk's details in its quiet line, escaped, before the choice", () => {
  const details = [{ name: "Team", value: "<Bench> & Co" }, { name: "Need", value: "Quote" }];
  assert.equal(blockLines(drawCard({ ...single, details }, now).blocks)[3],
    "Team: &lt;Bench&gt; &amp; Co · Need: Quote\n1. Accept the *estimate*.");
  assert.equal(blockLines(drawCard({ ...card, details }, now).blocks)[3], "Team: &lt;Bench&gt; &amp; Co · Need: Quote");
  const long = drawCard({ ...card, details, item: { text: "x".repeat(200) } }, now);
  assert.equal(blockLines(long.blocks)[2], "Team: &lt;Bench&gt; &amp; Co · Need: Quote");
});
