import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_ACTIONS, decodeCardRef, decodeMoreRef } from "../../agent/lib/card-actions.ts";
import {
  EMBED_COLORS, drawActivity, drawCard, drawMoreMenu, drawDigest, drawEscalationPicker, drawReceipt, drawRefusal, drawSettled, drawWhy,
  nextNames, settledLine, timeLeft, timeUsedBar, toSlackMessage, type Drawn,
} from "../../agent/lib/cards.ts";
import { blockControls, blockLines, messageBlocks } from "../support/blocks.ts";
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

// The same instant as a relative token: "in 2 hours", "3 minutes ago".
const agoToken = (seconds: number, utc: string) => `<!date^${seconds}^{ago}|2 Dec, ${utc} UTC>`;

/** Everything a person reads on a drawn card: the line above, then the embed and the answers. */
function cardLines(drawn: Drawn) {
  return blockLines(messageBlocks(toSlackMessage(drawn)));
}

function cardControls(drawn: Drawn) {
  return blockControls(messageBlocks(toSlackMessage(drawn)));
}

test("a waiting card is an embed: a colour bar, the item, a grid of facts, then each answer with its Approve", () => {
  const drawn = drawCard(card, now);
  const message = toSlackMessage(drawn);
  assert.equal(message.attachments.length, 2);
  assert.deepEqual(message.attachments.map(attachment => attachment.color), [EMBED_COLORS.urgent, EMBED_COLORS.urgent]);
  assert.deepEqual(cardLines(drawn), [
    "🔴 *Urgent* · Waiting for you",
    "*Requester Q*",
    "🔴 *Check the quote*\n> Can we use the shorter lead time?",
    "*Due*\n" + dueToken + "\n" + agoToken(1796220000, "14:00"),
    "*Group*\nWorkshop",
    "*1 · Answer 1*\nAccept the estimate.",
    "*2 · Answer 2*\nAsk for a revised estimate.",
  ]);
  const controls = cardControls(drawn);
  assert.deepEqual(controls.map(control => [control.action_id, control.text?.text]), [
    [CARD_ACTIONS.decide, "Approve 1"],
    [CARD_ACTIONS.decide + ".2", "Approve 2"],
    [CARD_ACTIONS.edit, "Edit"],
    [CARD_ACTIONS.more + ".why", "Why it matters"],
    [CARD_ACTIONS.more + ".hold", "Hold"],
    [CARD_ACTIONS.more + ".skip", "Skip"],
    [CARD_ACTIONS.more + ".escalate", "Escalate…"],
    [CARD_ACTIONS.more + ".watch", "🔔 Watch"],
  ]);
  assert.equal(controls[0].style, "primary");
  assert.equal(controls[1].style, undefined);
  assert.equal(controls[6].style, "danger");
  assert.deepEqual(decodeCardRef(controls[0].value), { cardId: "c-1", version: "2", choiceId: "a" });
  assert.deepEqual(decodeCardRef(controls[1].value), { cardId: "c-1", version: "2", choiceId: "b" });
  assert.deepEqual(decodeCardRef(controls[2].value), { cardId: "c-1", version: "2" });
  // The card's own buttons name no card message: the click carries it.
  assert.deepEqual(decodeMoreRef(controls[3].value), { cardId: "c-1", version: "2", action: "why" });
  // Approve asks once before it files.
  assert.ok(controls[0].confirm && controls[1].confirm);
  assert.match(JSON.stringify(controls[1].confirm), /Ask for a revised estimate/);
  assert.equal(drawn.fallbackText, "Check the quote\nUrgent · Due 2 Dec, 14:00 UTC");

  // An answer's short name heads its wording.
  const labelled = drawCard({ ...card, choices: [{ id: "a", label: "Accept", text: "Accept the estimate." }, card.choices[1]] }, now);
  assert.equal(cardLines(labelled)[5], "*1 · Accept*\nAccept the estimate.");
});

test("the colour bar and the line above say whose move it is", () => {
  const color = (changes: Partial<Card>) => toSlackMessage(drawCard({ ...card, ...changes }, now)).attachments[0].color;
  assert.equal(color({}), EMBED_COLORS.urgent);
  assert.equal(color({ priority: "normal" }), EMBED_COLORS.ready);
  assert.equal(color({ priority: "normal", state: "awaiting_approval" }), EMBED_COLORS.approval);
  assert.equal(color({ allowed: [] }), EMBED_COLORS.elsewhere);
  assert.equal(cardLines(drawCard({ ...card, priority: "normal", state: "awaiting_approval" }, now))[0], "Waiting for your approval");
});

test("when the item came in, the byline says how long ago and a bar shows the time to decide used", () => {
  // In at 11:00, due at 14:00, now 12:00: a third of the time is used.
  const drawn = drawCard({ ...card, item: { ...card.item, at: "2026-12-02T11:00:00Z" } }, now);
  const shown = cardLines(drawn);
  assert.equal(shown[1], "*Requester Q* · " + agoToken(1796209200, "11:00"));
  assert.equal(shown[5], "▰▰▰▱▱▱▱▱▱▱ 33% of the time to decide used");
  assert.equal(timeUsedBar("2026-12-02T11:00:00Z", "2026-12-02T12:00:00Z", now), "▰▰▰▰▰▰▰▰▰▰ 100% of the time to decide used");
  assert.equal(timeUsedBar("2026-12-02T11:00:00Z", null, now), undefined);
  assert.equal(timeUsedBar("2026-12-02T13:00:00Z", "2026-12-02T12:00:00Z", now), undefined);
});

test("every fixed time on a card is a local-time token followed by ', in your local time'", () => {
  const normal = drawCard({ ...card, priority: "normal" }, now);
  assert.equal(cardLines(normal)[3], "*Due*\n" + dueToken + "\n" + agoToken(1796220000, "14:00"));
  const late = drawCard({ ...card, priority: "normal" }, new Date("2026-12-02T15:00:00Z"));
  assert.equal(cardLines(late)[3], "*Due*\nOverdue, was " + dueToken + "\n" + agoToken(1796220000, "14:00"));
  assert.match(late.fallbackText, /Was due 2 Dec, 14:00 UTC$/);
  const none = drawCard({ ...card, priority: "normal", due_at: null }, now);
  assert.equal(cardLines(none)[3], "*Due*\nNo deadline");
  for (const drawn of [normal, late]) {
    // A relative token ("in 2 hours") needs no time zone; every other date token says it is local.
    const tokens = (JSON.stringify(toSlackMessage(drawn)).match(/<!date\^[^>]+>(, in your local time)?/g) ?? [])
      .filter(token => !token.includes("^{ago}|"));
    assert.ok(tokens.length > 0 && tokens.every(token => token.endsWith(", in your local time")));
  }
});

test("a hand-off note is the embed's last line, and View original appears only for an https link", () => {
  const drawn = drawCard({ ...card, history_note: "Sent for a second review." }, now);
  assert.equal(cardLines(drawn)[5], "Sent for a second review.");
  const linked = drawCard({ ...card, item: { ...card.item, link: "https://desk.invalid/c-1" } }, now);
  const original = cardControls(linked).find(button => button.text?.text === "View original");
  assert.equal(original?.url, "https://desk.invalid/c-1");
  const unsafe = drawCard({ ...card, item: { ...card.item, link: "javascript:alert(1)" } }, now);
  assert.ok(!JSON.stringify(toSlackMessage(unsafe)).includes("View original"));
  const menu = drawMoreMenu({ ...card, item: { ...card.item, link: "https://desk.invalid/c-1" } }, "1.2");
  assert.equal(blockControls(menu.blocks).find(button => button.text?.text === "View original")?.url, "https://desk.invalid/c-1");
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
  assert.deepEqual(cardControls(decideOnly).map(control => control.action_id),
    [CARD_ACTIONS.decide, CARD_ACTIONS.decide + ".2", CARD_ACTIONS.more + ".why", CARD_ACTIONS.more + ".watch"]);

  const waiting = drawCard({ ...card, allowed: [] }, now);
  assert.deepEqual(cardControls(waiting).map(control => control.action_id), [CARD_ACTIONS.more + ".why", CARD_ACTIONS.more + ".watch"]);
  assert.equal(cardLines(waiting)[0], "🔴 *Urgent* · Waiting on someone else");

  for (const [state, line] of [["done", "✅ Done · Check the quote"], ["held", "⏸️ Held · Check the quote"]] as const) {
    const settled = drawCard({ ...card, state }, now);
    assert.deepEqual(blockLines(settled.blocks), [line]);
    assert.equal(settled.blocks.length, 1);
    // An update that settles a card clears the embed.
    assert.deepEqual(toSlackMessage(settled).attachments, []);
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

test("desk text stays escaped in every mrkdwn part of the embed", () => {
  const item = { text: "<!channel> <@U123> @here @everyone @CHANNEL & *urgent*", author: "<@U9> & co" };
  const details = [{ name: "<Team>", value: "<!here> & Co" }];
  const choices = [{ id: "a", label: "<b>", text: "<!channel> yes & *now*" }];
  const drawn = drawCard({ ...card, title: "Quote <A> & <B>", item, details, choices, history_note: "<!here> moved by *someone*" }, now);
  const message = toSlackMessage(drawn);
  const shown = blockLines(messageBlocks(message));
  assert.equal(shown[1], "*&lt;@U9&gt; &amp; co*");
  assert.equal(shown[2], "🔴 *Quote &lt;A&gt; &amp; &lt;B&gt;*\n> &lt;!channel&gt; &lt;@U123&gt; @​here @​everyone @​CHANNEL &amp; *urgent*");
  assert.equal(shown[5], "*&lt;Team&gt;*\n&lt;!here&gt; &amp; Co");
  assert.equal(shown[6], "&lt;!here&gt; moved by *someone*");
  assert.equal(shown[7], "*1 · &lt;b&gt;*\n&lt;!channel&gt; yes &amp; *now*");
  assert.equal(message.mrkdwn, false);
  assert.equal(message.text, "Quote &lt;A&gt; &amp; &lt;B&gt;\nUrgent · Due 2 Dec, 14:00 UTC");
  // Apart from date tokens, no "<" reaches a mrkdwn part from desk text. Plain text, such as a confirm dialog, shows it literally.
  const mrkdwn = JSON.stringify(message.attachments).match(/\{"type":"mrkdwn","text":"(?:[^"\\]|\\.)*"\}/g) ?? [];
  assert.ok(mrkdwn.length > 5);
  for (const part of mrkdwn) assert.doesNotMatch(part.replace(/<!date\^[^>]+>/g, ""), /</, part);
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

test("a card with one choice keeps every line of the item inside the quote", () => {
  const drawn = drawCard(single, now);
  assert.equal(cardLines(drawn)[2], "🔴 *Check the quote*\n> Can we use the shorter lead time?\n> The &lt;supplier&gt; agreed.");
  assert.equal(cardLines(drawn)[5], "*1 · Answer 1*\nAccept the *estimate*.");
  assert.deepEqual(cardControls(drawn).map(button => button.text?.text),
    ["Approve 1", "Edit", "Why it matters", "View original", "Hold", "Skip", "Escalate…", "🔔 Watch"]);
});

test("every control on a card has its own action ID, as Slack requires", () => {
  for (const drawn of [drawCard(card, now), drawCard(single, now), drawMoreMenu(single, "1.2")]) {
    const ids = cardControls(drawn).map(control => control.action_id);
    assert.equal(new Set(ids).size, ids.length, ids.join(", "));
  }
});

test("long desk text is cut to Slack's limits and the grid holds the desk's first four details", () => {
  const details = Array.from({ length: 6 }, (_, index) => ({ name: `Fact ${index}`, value: "v" }));
  const drawn = drawCard({ ...card, title: "t".repeat(400), item: { text: "x".repeat(4000) }, details }, now);
  const blocks = messageBlocks(toSlackMessage(drawn));
  for (const block of blocks) {
    const text = (block as { text?: { text: string } }).text?.text ?? "";
    assert.ok(text.length <= 3000, `${block.type} is ${text.length} characters`);
  }
  // Due, Group, then the desk's first four details.
  assert.equal((blocks.find(block => block.fields) as unknown as { fields: unknown[] }).fields.length, 6);
});

test("More opens a private menu of the card's other actions, each naming the card message", () => {
  const drawn = drawMoreMenu(single, "1796220000.000100");
  const buttons = blockControls(drawn.blocks);
  assert.deepEqual(buttons.map(button => button.text?.text),
    ["Why it matters", "View original", "Hold", "Skip", "Escalate…", "🔔 Watch"]);
  assert.equal(buttons[1].url, "https://desk.example/items/1");
  for (const button of buttons) {
    const ref = decodeMoreRef(button.value)!;
    assert.equal(ref.cardTs, "1796220000.000100");
    assert.ok(button.action_id.startsWith(CARD_ACTIONS.more + "."));
  }
  const limited = blockControls(drawMoreMenu({ ...single, allowed: ["hold"], item: { ...single.item, link: null } }, "1.2").blocks);
  assert.deepEqual(limited.map(button => button.text?.text), ["Why it matters", "Hold", "🔔 Watch"]);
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

test("a card shows the desk's details in the grid, after Due and Group", () => {
  const details = [{ name: "Team", value: "Bench" }, { name: "Need", value: "Quote" }];
  const shown = cardLines(drawCard({ ...card, details }, now));
  assert.deepEqual(shown.slice(4, 7), ["*Group*\nWorkshop", "*Team*\nBench", "*Need*\nQuote"]);
});

test("decision 75: a card on hold says why and offers no action", () => {
  const held = drawCard({ ...card, allowed: [], held_reason: "Legal hold: wait for the legal team." }, now);
  assert.equal(cardLines(held)[0], "🔴 *Urgent* · ⏸️ On hold: Legal hold: wait for the legal team.");
  assert.deepEqual(cardControls(held).map(control => control.action_id), [CARD_ACTIONS.more + ".why", CARD_ACTIONS.more + ".watch"]);
});

test("decision 75: a claim says who is working on the card, and More offers claim or release", () => {
  const until = "2026-12-02T12:15:00Z";
  const mine = drawCard({
    ...card, allowed: ["decide", "release"], claimed_by: { person: { id: "p-q", display_name: "Reviewer Q" }, until },
  }, now);
  assert.ok(cardLines(mine).some(line => line.startsWith("✋ You're working on this until <!date^")));
  assert.equal(cardLines(mine)[0], "🔴 *Urgent* · Waiting for you · ✋ You're on it");
  assert.ok(cardControls(mine).some(control => control.action_id === CARD_ACTIONS.more + ".release"));

  const theirs = drawCard({
    ...card, allowed: [], claimed_by: { person: { id: "p-r", display_name: "Reviewer R" }, until },
  }, now);
  assert.equal(cardLines(theirs)[0], "🔴 *Urgent* · Someone else is working on this");
  assert.ok(cardLines(theirs).some(line => line.startsWith("✋ Reviewer R is working on this until")));

  const free = drawCard({ ...card, allowed: ["decide", "claim"] }, now);
  assert.ok(cardControls(free).some(control => control.action_id === CARD_ACTIONS.more + ".claim"));
});

test("decision 75: the approver gets Decline beside the Approve buttons; the reason form asks why (decision 83)", () => {
  const drawn = drawCard({ ...card, state: "awaiting_approval", allowed: ["decide", "decline"] }, now);
  const ids = cardControls(drawn).map(control => control.action_id);
  assert.deepEqual(ids, [CARD_ACTIONS.decide, CARD_ACTIONS.decide + ".2", CARD_ACTIONS.decline, CARD_ACTIONS.more + ".why", CARD_ACTIONS.more + ".watch"]);
  const first = cardControls(drawn)[2];
  assert.equal(first.style, "danger");
  assert.equal(first.confirm, undefined);
  assert.deepEqual(decodeCardRef(first.value!), { cardId: "c-1", version: "2" });
  assert.equal(cardControls(drawCard(card, now)).some(control => control.action_id === CARD_ACTIONS.decline), false);
});

test("decision 75: the settled line offers Undo until the desk's deadline, then not", () => {
  const next = { id: "p-r", display_name: "Reviewer R" };
  assert.equal(settledLine({ ...receipt, action: "decline", outcome: "declined", next }), "↩️ Declined by you · back with Reviewer R");
  assert.equal(settledLine({ ...receipt, action: "undo", outcome: "undone" }), "↶ Undone by you");
  const settled = { id: "c-1", version: "3", title: "Check the quote", state: "done" } as const;
  const open = drawSettled(settled, "✅ Approved 1 by you", { undo: { id: "r-1", undo_until: "2026-12-02T12:05:00Z" }, now });
  const undo = blockControls(open.blocks).find(control => control.action_id === CARD_ACTIONS.undo);
  assert.ok(undo);
  assert.deepEqual(decodeCardRef(undo.value!), { cardId: "c-1", version: "3", receiptId: "r-1" });
  const late = drawSettled(settled, "✅ Approved 1 by you", { undo: { id: "r-1", undo_until: "2026-12-02T11:59:00Z" }, now });
  assert.deepEqual(blockControls(late.blocks).map(control => control.action_id), [CARD_ACTIONS.receipt]);
  assert.equal(drawSettled(settled, "✅ Approved 1 by you", { undo: { id: "r-1" }, now }).blocks.length, 1);
});

test("decision 83: a receipt sent to several people names them all, in the desk's order", () => {
  const people = [
    { id: "p-a", display_name: "Approver A" }, { id: "p-b", display_name: "Approver B" }, { id: "p-c", display_name: "Approver C" },
  ];
  assert.equal(nextNames({ next: people[0], recipients: people }), "Approver A, Approver B or Approver C");
  assert.equal(nextNames({ next: people[0], recipients: people.slice(0, 2) }), "Approver A or Approver B");
  // Without a list, the one next person; without either, nobody.
  assert.equal(nextNames({ next: people[1] }), "Approver B");
  assert.equal(nextNames({}), undefined);
  assert.equal(
    settledLine({ ...receipt, outcome: "escalated", action: "escalate", next: people[0], recipients: people.slice(0, 2) }).endsWith("now with Approver A or Approver B"),
    true,
  );
});
