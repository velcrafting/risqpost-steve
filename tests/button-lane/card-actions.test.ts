import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { slackChannel } from "eve/channels/slack";
import { CARD_ACTIONS, DIGEST_ACTIONS, decodeCardRef, decodeMoreRef, encodeMoreRef, handleCardAction, handleDigestAction } from "../../agent/lib/card-actions.ts";
import { EMBED_COLORS } from "../../agent/lib/cards.ts";
import type { Receipt } from "../../agent/lib/desk-types.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { createFakeSlack, type SlackMessageCall } from "../support/fake-slack.ts";
import { signSlackAction } from "../support/sign-slack.ts";
import { blockControls, blockLines, messageBlocks } from "../support/blocks.ts";
import { FEEDBACK_ACTION, feedbackBlocks, handleFeedback } from "../../agent/lib/feedback.ts";

const now = Date.parse("2026-12-02T14:02:00Z");
const deskOrigin = "http://desk.invalid";
const fakeCredential = "desk-test-credential";
const fakeSigningSecret = "slack-test-signature";
const reviewer = "slack:TTEST:UREVIEW";
const legal = "slack:TTEST:ULEGAL";
const messageTs = "1796220120.000002";
const threadTs = "1796220120.000001";

function setup(t: TestContext) {
  const standin = createStandin({
    fixture: fixture as Fixture,
    actors: { [reviewer]: "p-reviewer", [legal]: "p-legal" },
    token: fakeCredential,
    now: () => now,
  });
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { DESK_URL: deskOrigin, DESK_TOKEN: fakeCredential };

  const requests: Request[] = [];
  let closed = false;
  let dropWriteReply = false;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).origin, deskOrigin);
    requests.push(request.clone());
    if (closed) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    const response = await standin.handle(request);
    if (dropWriteReply && request.method === "POST") throw new TypeError("fetch failed");
    return response;
  });

  return {
    requests,
    async close() {
      await standin.close();
      closed = true;
    },
    dropWriteReply() { dropWriteReply = true; },
    async activity(cardId: string, actor = reviewer): Promise<Receipt[]> {
      const response = await standin.handle(new Request(`${deskOrigin}/v1/cards/${cardId}/activity`, {
        headers: { Authorization: `Bearer ${fakeCredential}`, "X-Desk-Actor": actor },
      }));
      assert.equal(response.status, 200);
      return (await response.json()).receipts;
    },
  };
}

function startChannel(reply?: Parameters<typeof createFakeSlack>[0]) {
  const fake = createFakeSlack(reply);
  const channel = slackChannel({
    credentials: { botToken: "slack-test-credential", signingSecret: fakeSigningSecret },
    api: { apiBaseUrl: "https://slack.invalid/api/", fetch: fake.fetch },
    async onInteraction(action, ctx) {
      if (await handleDigestAction(action, ctx)) return;
      await handleCardAction(action, ctx);
    },
  });
  const route = channel.routes.find(route => route.transport !== "websocket" && route.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  let sessionOperations = 0;
  const noSession = (): never => {
    sessionOperations += 1;
    return assert.fail("The button lane must never use a model session");
  };
  const source = {
    create: noSession, send: noSession, respond: noSession, cancel: noSession,
    compact: noSession, clear: noSession, end: noSession,
  };

  return {
    calls: fake.calls,
    async click(options: Parameters<typeof signSlackAction>[1], signingSecret = fakeSigningSecret) {
      const pending: Promise<unknown>[] = [];
      const result = await route.handler(signSlackAction(signingSecret, { messageTs, ...options }), {
        from: () => source, resolveSession: noSession, attachSession: noSession, to: noSession,
        params: {}, experimental: { subscriptions: { emit: noSession } },
        waitUntil: task => pending.push(task), requestIp: null,
        describe: noSession, listSkillFiles: noSession, readSkill: noSession, invokeTool: noSession,
      });
      await Promise.all(pending);
      assert.equal(sessionOperations, 0);
      return result.status;
    },
  };
}

function controls(body: SlackMessageCall, actionId: string) {
  assert.ok(body.blocks);
  return blockControls(messageBlocks(body as never)).filter(control => control.action_id === actionId);
}

/** What the message shows. Its own sections are plain text; a card's embed is escaped mrkdwn. */
function sectionLines(body: SlackMessageCall) {
  assert.ok(body.blocks);
  for (const block of body.blocks) if (block.type === "section") assert.equal(block.text?.type, "plain_text");
  return blockLines(messageBlocks(body as never));
}

/** Choose an option in the card's ⋯ menu (rich-text layout). */
function more(body: SlackMessageCall, action: string) {
  const [menu] = controls(body, CARD_ACTIONS.more);
  const option = menu?.options?.find(option => decodeMoreRef(option.value)?.action === action);
  assert.ok(option, "Missing ⋯ option " + action);
  return { actionId: CARD_ACTIONS.more, selectedOptionValue: option.value };
}

/**
 * Choose one of the card's other actions. The card has a button for each; an
 * older native card had a More button that opened a private menu, and the menu
 * message is removed from `calls` afterwards.
 */
async function chooseMore(channel: ReturnType<typeof startChannel>, body: SlackMessageCall, action: string) {
  const [direct] = controls(body, `${CARD_ACTIONS.more}.${action}`);
  if (direct) {
    assert.equal(decodeMoreRef(direct.value)?.cardTs, undefined);
    return channel.click({ actionId: direct.action_id, value: direct.value, messageTs });
  }
  if (controls(body, CARD_ACTIONS.more).length) return channel.click({ ...more(body, action), messageTs });
  const [button] = controls(body, CARD_ACTIONS.menu);
  assert.ok(button, "Missing More button");
  assert.equal(await channel.click({ actionId: button.action_id, value: button.value, messageTs }), 200);
  const menu = channel.calls.pop()!;
  assert.equal(menu.method, "chat.postEphemeral");
  const option = blockControls(menu.body.blocks).find(control => decodeMoreRef(control.value)?.action === action);
  assert.ok(option, "Missing More option " + action);
  assert.equal(decodeMoreRef(option.value)?.cardTs, messageTs);
  // The click comes from the private menu, which has its own timestamp.
  return channel.click({ actionId: option.action_id, value: option.value, messageTs: "1796220120.000077" });
}

function open(cardId: string, userId?: string) {
  return { actionId: CARD_ACTIONS.open, value: JSON.stringify({ cardId, version: "1" }), userId };
}

function approve(cardId: string, userId?: string) {
  return { actionId: CARD_ACTIONS.decide, value: JSON.stringify({ cardId, version: "1", choiceId: "a" }), userId };
}

function checkReceiptLine(body: SlackMessageCall, summary: string, parentTs = messageTs) {
  assert.equal(body.thread_ts, parentTs);
  assert.equal(body.text, summary);
  assert.deepEqual(sectionLines(body), [summary]);
}

test("the reviewer opens and approves a drawn choice, which redraws the card and records one receipt", async t => {
  const { requests, activity } = setup(t);
  const channel = startChannel();
  const { click, calls } = channel;
  assert.equal(await click(open("c-103")), 200);
  assert.equal(calls[0].body.channel, "DTEST");
  assert.equal(calls[0].body.thread_ts, undefined);
  assert.equal(calls[0].body.mrkdwn, "false");
  // The card is an embed: who wrote the item, the title and the quoted item, the desk's details in the grid, then the choice.
  const shown = sectionLines(calls[0].body);
  assert.ok(shown.some(line => line.startsWith("*A customer* · <!date^")), shown.join("\n"));
  assert.ok(shown.includes("*A thank-you from a long-time customer*\n> Five years with Cedarline and the support team is still the best."));
  assert.ok(shown.includes("*Route*\nCommunity") && shown.includes("*Status*\nChoices ready"));
  assert.ok(shown.includes("*1 · Thank them*\nThank you for five years. We will pass this on to the team."));
  assert.equal((calls[0].body.attachments as { color: string }[])[0].color, EMBED_COLORS.ready);
  // Why it matters moved into the ⋯ menu, and shows only to the person who asks.
  assert.ok(!sectionLines(calls[0].body).includes("Praise from a long-time customer. A short thank-you is usual."));
  assert.equal(await chooseMore(channel, calls[0].body, "why"), 200);
  const why = calls.pop()!;
  assert.equal(why.method, "chat.postEphemeral");
  assert.equal(why.body.user, "UREVIEW");
  assert.deepEqual(sectionLines(why.body), ["Why it matters\nPraise from a long-time customer. A short thank-you is usual."]);
  const choices = controls(calls[0].body, CARD_ACTIONS.decide);
  assert.equal(choices.length, 1);
  assert.equal(await click({ actionId: choices[0].action_id, value: choices[0].value, label: choices[0].text?.text, threadTs }), 200);

  const receipts = await activity("c-103");
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].actor.id, "p-reviewer");
  assert.equal(receipts[0].outcome, "awaiting_approval");
  const [write] = requests.filter(request => request.method === "POST");
  assert.equal(write.headers.get("Idempotency-Key"), "steve.card.decide:c-103:1:UREVIEW");
  assert.deepEqual(await write.json(), { choice_id: "a", version: "1" });
  assert.deepEqual(calls.map(call => call.method), ["chat.postMessage", "chat.update", "chat.postMessage"]);
  assert.equal(calls[1].body.ts, messageTs);
  assert.equal(controls(calls[1].body, CARD_ACTIONS.decide).length, 0);
  // The card leaves the reviewer's hands, so it shrinks to one line with View receipt.
  assert.deepEqual(sectionLines(calls[1].body), [
    "📨 Approved 1 by you · sent for a second approval · now with Ilya Brandt · A thank-you from a long-time customer",
    // Decision 79: it moved on to someone else, so Steve follows it for the reviewer.
    "🔔 I'll tell you in this thread when it moves.",
  ]);
  assert.equal((calls[1].body.blocks?.[0] as { accessory?: { action_id: string } }).accessory?.action_id, CARD_ACTIONS.receipt);
  assert.equal(receipts[0].summary, "Mara Quill sent the decision for approval · 14:02");
  checkReceiptLine(calls[2].body, receipts[0].summary, threadTs);
});

test("an escalation is available to Legal after a fresh channel starts against the same desk", async t => {
  const { activity } = setup(t);
  const reviewerChannel = startChannel();
  await reviewerChannel.click(open("c-102"));
  // Escalate… in the ⋯ menu shows the reason picker privately; picking redraws the card itself.
  await chooseMore(reviewerChannel, reviewerChannel.calls[0].body, "escalate");
  const picker = reviewerChannel.calls[1];
  assert.equal(picker.method, "chat.postEphemeral");
  assert.equal(picker.body.user, "UREVIEW");
  const escalation = controls(picker.body, CARD_ACTIONS.escalate)[0];
  const selected = escalation.options?.find(option => JSON.parse(option.value).reasonId === "r-legal");
  assert.ok(selected);
  assert.equal(JSON.parse(selected.value).cardTs, messageTs);
  await reviewerChannel.click({
    actionId: escalation.action_id,
    value: "unused button value",
    selectedOptionValue: selected.value,
    messageTs: "1796220120.000099",
  });
  reviewerChannel.calls.splice(1, 1);
  assert.deepEqual(reviewerChannel.calls.map(call => call.method), ["chat.postMessage", "chat.update", "chat.postMessage"]);
  assert.equal(reviewerChannel.calls[1].body.ts, messageTs);

  const legalChannel = startChannel();
  await legalChannel.click({ ...open("c-102", "ULEGAL"), channelId: "DLEGAL" });
  // The desk's history note is the embed's last line.
  assert.ok(sectionLines(legalChannel.calls[0].body).includes("Mara Quill escalated the card (Needs a legal view)."));
  const [choice] = controls(legalChannel.calls[0].body, CARD_ACTIONS.decide);
  // The card was opened by a click on a message in the DM, which it remembers as its digest.
  assert.deepEqual(JSON.parse(choice.value!), { cardId: "c-102", version: "2", digestTs: messageTs, choiceId: "a" });
  await legalChannel.click({ actionId: choice.action_id, value: choice.value, userId: "ULEGAL", channelId: "DLEGAL" });
  // Nothing else waits for Legal, so Steve ticks the digest the card came from.
  assert.deepEqual(legalChannel.calls.map(call => call.method), ["chat.postMessage", "chat.update", "chat.postMessage", "reactions.add"]);
  const { channel, timestamp, name } = legalChannel.calls[3].body as Record<string, unknown>;
  assert.deepEqual({ channel, timestamp, name }, { channel: "DLEGAL", timestamp: messageTs, name: "white_check_mark" });
  assert.ok(legalChannel.calls.every(call => call.body.channel === "DLEGAL"));

  const receipts = await activity("c-102", legal);
  assert.deepEqual(receipts.map(({ actor, outcome, summary }) => [actor.id, outcome, summary]), [
    ["p-reviewer", "escalated", "Mara Quill escalated the card (Needs a legal view) · 14:02"],
    ["p-legal", "awaiting_approval", "Priya Nair sent the decision for approval · 14:02"],
  ]);
  checkReceiptLine(reviewerChannel.calls[2].body, receipts[0].summary);
  checkReceiptLine(legalChannel.calls[2].body, receipts[1].summary);
});

test("role and unknown actor refusals are private and leave the card unchanged", async t => {
  const { activity } = setup(t);
  const { click, calls } = startChannel();
  await click(approve("c-101", "ULEGAL"));
  await click(approve("c-101", "UUNKNOWN"));
  assert.deepEqual(calls.map(({ method, body }) => [method, body.user, body.text]), [
    ["chat.postEphemeral", "ULEGAL", "This card waits on the assigned reviewer, who can take that action."],
    ["chat.postEphemeral", "UUNKNOWN", "The desk does not know who you are. Ask the desk administrator to map your identity."],
  ]);
  assert.deepEqual(await activity("c-101"), []);
});

test("an invisible card removes the clicked message's controls without showing any card data", async t => {
  setup(t);
  const { click, calls } = startChannel();
  await click(open("c-201"));
  assert.deepEqual(calls.map(({ method, body }) => [method, body.ts, body.user, sectionLines(body)]), [
    ["chat.update", messageTs, undefined, ["This card is no longer available to you."]],
    ["chat.postEphemeral", undefined, "UREVIEW", ["This card is no longer available to you."]],
  ]);
  assert.ok(calls.every(({ body }) => body.blocks?.length === 1 && !body.blocks[0].elements));
});

test("an invalid signature is rejected before touching the desk or Slack", async t => {
  const { requests } = setup(t);
  const { click, calls } = startChannel();
  assert.equal(await click(approve("c-103"), "wrong-test-signature"), 401);
  assert.deepEqual(requests, []);
  assert.deepEqual(calls, []);
});

test("two people clicking on the same version record only the first and redraw for the stale clicker", async t => {
  const { requests, activity } = setup(t);
  const { click, calls } = startChannel();
  await click(approve("c-103"));
  await click(approve("c-103", "ULEGAL"));
  assert.deepEqual((await activity("c-103")).map(receipt => receipt.actor.id), ["p-reviewer"]);
  assert.deepEqual(requests.filter(request => request.method === "POST").map(request => [
    request.headers.get("X-Desk-Actor"), request.headers.get("Idempotency-Key"),
  ]), [
    [reviewer, "steve.card.decide:c-103:1:UREVIEW"],
    [legal, "steve.card.decide:c-103:1:ULEGAL"],
  ]);
  assert.deepEqual(calls.slice(2).map(call => call.method), ["chat.update", "chat.postEphemeral"]);
  assert.equal(calls[2].body.ts, messageTs);
  assert.equal(controls(calls[2].body, CARD_ACTIONS.decide).length, 0);
  assert.equal(calls[3].body.user, "ULEGAL");
  assert.equal(calls[3].body.text, "This card changed. Open it again and retry.");
});

test("a double click records only one desk receipt", async t => {
  const { activity } = setup(t);
  const { click } = startChannel();
  await Promise.all([click(approve("c-103")), click(approve("c-103"))]);
  assert.equal((await activity("c-103")).length, 1);
});

for (const [kind, outcome, from] of [
  ["hold", "held", "⋯ menu"], ["skip", "skipped", "⋯ menu"],
  // Buttons on cards posted before the calm card keep working.
  ["hold", "held", "earlier button"], ["skip", "skipped", "earlier button"],
] as const) {
  test(`${kind} from the ${from} uses the clicked version, redraws without controls and sends the receipt`, async t => {
    const { activity } = setup(t);
    const { click, calls } = startChannel();
    await click(from === "⋯ menu"
      ? { actionId: CARD_ACTIONS.more, selectedOptionValue: encodeMoreRef({ cardId: "c-103", version: "1", action: kind }) }
      : { ...open("c-103"), actionId: CARD_ACTIONS[kind] });
    const [receipt] = await activity("c-103");
    assert.equal(receipt.outcome, outcome);
    assert.deepEqual(calls.map(call => call.method), ["chat.update", "chat.postMessage"]);
    assert.equal(calls[0].body.ts, messageTs);
    // Only View receipt is left, and the embed is cleared.
    assert.deepEqual(blockControls(calls[0].body.blocks).map(control => control.action_id), [CARD_ACTIONS.receipt]);
    assert.deepEqual(calls[0].body.attachments, []);
    checkReceiptLine(calls[1].body, `Mara Quill ${outcome} the card · 14:02`);
  });
}

test("a closed desk leaves the controls and privately confirms no action was recorded", async t => {
  const { close, activity } = setup(t);
  await close();
  const { click, calls } = startChannel();
  await click(approve("c-103"));
  assert.deepEqual(calls.map(({ method, body }) => [method, body.user, body.text]), [
    ["chat.postEphemeral", "UREVIEW", "Steve could not reach the desk. Nothing was recorded."],
  ]);
  assert.deepEqual(await activity("c-103"), []);
});

test("a lost write reply leaves the controls and reports an unconfirmed outcome privately", async t => {
  const { activity, dropWriteReply } = setup(t);
  dropWriteReply();
  const { click, calls } = startChannel();
  await click(approve("c-103"));
  assert.equal((await activity("c-103")).length, 1);
  assert.deepEqual(calls.map(({ method, body }) => [method, body.user, body.text]), [
    ["chat.postEphemeral", "UREVIEW", "Steve could not reach the desk to confirm your action. Try again."],
  ]);
});

test("a Slack redraw rejection cannot turn a recorded action into a desk failure", async t => {
  const { activity } = setup(t);
  const { click, calls } = startChannel(method => ({ ok: method !== "chat.update" }));
  await click(approve("c-103"));
  const [receipt] = await activity("c-103");
  assert.deepEqual(calls.map(call => call.method), ["chat.update", "chat.postMessage", "chat.postEphemeral"]);
  checkReceiptLine(calls[1].body, receipt.summary);
  assert.equal(calls[2].body.text, "The desk recorded your action. Steve could not finish updating Slack.");
});

test("other controls and malformed card references do nothing, and edit stays a private placeholder", async t => {
  const { requests } = setup(t);
  const { click, calls } = startChannel();
  await click({ actionId: "other.control", value: "ignored" });
  await click({ actionId: CARD_ACTIONS.open, value: "null" });
  await click({ actionId: CARD_ACTIONS.decide, value: '{"cardId":"c-103","version":"1","choiceId":[]}' });
  await click({ ...open("c-102"), actionId: CARD_ACTIONS.escalate, selectedOptionValue: '{"cardId":"c-102","version":"1"}' });
  await click({ ...open("c-103"), actionId: CARD_ACTIONS.edit });
  assert.deepEqual(requests, []);
  assert.deepEqual(calls.map(({ method, body }) => [method, body.user, body.text]), [
    ["chat.postEphemeral", "UREVIEW", "Editing is not built yet."],
  ]);
});

test("View receipt on a settled card shows the desk's record privately and writes nothing", async t => {
  const { requests } = setup(t);
  const { click, calls } = startChannel();
  await click(approve("c-103"));
  const settled = calls[0].body;
  const button = (settled.blocks?.[0] as { accessory?: { action_id: string; value: string } }).accessory;
  assert.equal(button?.action_id, CARD_ACTIONS.receipt);
  const writes = requests.filter(request => request.method === "POST").length;
  await click({ actionId: button!.action_id, value: button!.value });
  const shown = calls.at(-1)!;
  assert.equal(shown.method, "chat.postEphemeral");
  assert.equal(shown.body.user, "UREVIEW");
  assert.deepEqual(sectionLines(shown.body), ["Receipt\nMara Quill sent the decision for approval · 14:02"]);
  assert.equal(requests.filter(request => request.method === "POST").length, writes);
});

test("feedback buttons under a reply are thanked privately and record nothing", async () => {
  const fake = createFakeSlack();
  const channel = slackChannel({
    credentials: { botToken: "slack-test-credential", signingSecret: fakeSigningSecret },
    api: { apiBaseUrl: "https://slack.invalid/api/", fetch: fake.fetch },
    async onInteraction(action, ctx) {
      assert.equal(await handleFeedback(action, ctx), true);
    },
  });
  const route = channel.routes.find(route => route.transport !== "websocket" && route.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  const pending: Promise<unknown>[] = [];
  const never = (): never => assert.fail("Feedback must not start a session");
  await route.handler(signSlackAction(fakeSigningSecret, { actionId: FEEDBACK_ACTION, value: "helpful", messageTs }), {
    from: () => ({ create: never, send: never, respond: never, cancel: never, compact: never, clear: never, end: never }),
    resolveSession: never, attachSession: never, to: never, params: {},
    experimental: { subscriptions: { emit: never } }, waitUntil: task => pending.push(task), requestIp: null,
    describe: never, listSkillFiles: never, readSkill: never, invokeTool: never,
  });
  await Promise.all(pending);
  assert.deepEqual(fake.calls.map(({ method, body }) => [method, body.user, body.text]), [
    ["chat.postEphemeral", "UREVIEW", "Thanks for the feedback."],
  ]);
  assert.equal(feedbackBlocks[0].elements[0].type, "feedback_buttons");
});

test("once nothing waits for the person, Steve ticks the digest the cards came from, once", async t => {
  setup(t);
  const channel = startChannel();
  const { click, calls } = channel;
  const digestTs = "1796220000.000500";
  const ticks = () => calls.filter(call => call.method === "reactions.add");
  for (const [index, cardId] of ["c-101", "c-102", "c-103"].entries()) {
    const posted = calls.length;
    // Open from the digest: the click's message is the digest.
    assert.equal(await click({ ...open(cardId), messageTs: digestTs }), 200);
    const card = calls[posted];
    assert.equal(card.method, "chat.postMessage");
    const [hold] = controls(card.body, `${CARD_ACTIONS.more}.hold`);
    assert.equal(decodeMoreRef(hold.value)?.digestTs, digestTs);
    const [approve] = controls(card.body, CARD_ACTIONS.decide);
    assert.equal(decodeCardRef(approve.value)?.digestTs, digestTs);
    assert.equal(await click({ actionId: hold.action_id, value: hold.value, messageTs: `1796220300.00000${index}` }), 200);
    // The tick comes only after the last card leaves the person's hands.
    assert.equal(ticks().length, index === 2 ? 1 : 0);
  }
  assert.deepEqual([ticks()[0].body.channel, ticks()[0].body.timestamp, ticks()[0].body.name], ["DTEST", digestTs, "white_check_mark"]);
});

test("a card opened outside a DM, or without a digest, never ticks anything", async t => {
  setup(t);
  const { click, calls } = startChannel(method =>
    method === "conversations.open" ? { ok: true, channel: { id: "DREVIEW" } } as never : { ok: true });
  assert.equal(await click({ ...open("c-103"), channelId: "C0SHARED", messageTs: "1796220000.000500" }), 200);
  const card = calls.find(call => call.method === "chat.postMessage" && call.body.channel === "DREVIEW");
  assert.ok(card);
  const [approve] = controls(card.body, CARD_ACTIONS.decide);
  assert.equal(decodeCardRef(approve.value)?.digestTs, undefined);
});

test("Pin pins the digest in the DM; a repeat or a shared conversation gets a private line", async t => {
  setup(t);
  const digestTs = "1796220000.000500";
  const pinned = startChannel();
  assert.equal(await pinned.click({ actionId: DIGEST_ACTIONS.pin, value: "pin", messageTs: digestTs }), 200);
  assert.deepEqual(pinned.calls.map(call => [call.method, call.body.channel, call.body.timestamp]), [["pins.add", "DTEST", digestTs]]);

  const repeat = startChannel(method => method === "pins.add" ? { ok: false, error: "already_pinned" } as never : { ok: true });
  await repeat.click({ actionId: DIGEST_ACTIONS.pin, value: "pin", messageTs: digestTs });
  assert.deepEqual(repeat.calls.map(call => call.method), ["pins.add", "chat.postEphemeral"]);
  assert.deepEqual(sectionLines(repeat.calls[1].body), ["This digest is already pinned."]);

  const shared = startChannel();
  await shared.click({ actionId: DIGEST_ACTIONS.pin, value: "pin", messageTs: digestTs, channelId: "C0SHARED" });
  assert.deepEqual(shared.calls.map(call => call.method), ["chat.postEphemeral"]);
});

test("decision 75: Undo on the settled line puts the card back, and the claim comes and goes from More", async t => {
  // The desk's clock and Steve's agree, so the undo deadline is still ahead.
  t.mock.timers.enable({ apis: ["Date"], now: now + 60_000 });
  const { requests, activity } = setup(t);
  const channel = startChannel();
  const { click, calls } = channel;
  await click(approve("c-103"));
  const [undo] = controls(calls[0].body, CARD_ACTIONS.undo);
  assert.ok(undo, "The settled line offers Undo");
  const receiptId = (await activity("c-103"))[0].id;
  assert.equal(decodeCardRef(undo.value)?.receiptId, receiptId);

  assert.equal(await click({ actionId: undo.action_id, value: undo.value }), 200);
  const receipts = await activity("c-103");
  assert.deepEqual(receipts.map(({ outcome }) => outcome), ["awaiting_approval", "undone"]);
  const [, , redraw, line] = calls;
  assert.equal(redraw.method, "chat.update");
  assert.equal(controls(redraw.body, CARD_ACTIONS.decide).length, 1, "the card waits on the reviewer again");
  assert.equal(line.method, "chat.postMessage");
  assert.equal(line.body.text, receipts[1].summary);
  // The undo's key names the receipt, so a double click undoes once.
  const write = requests.filter(request => request.method === "POST").at(-1)!;
  assert.match(write.headers.get("Idempotency-Key") ?? "", new RegExp(`:${receiptId}$`));

  // A repeated click on the same Undo records nothing more.
  await click({ actionId: undo.action_id, value: undo.value });
  assert.equal((await activity("c-103")).length, 2);

  assert.equal(await chooseMore(channel, redraw.body, "claim"), 200);
  const claimed = calls.at(-1)!;
  assert.equal(claimed.method, "chat.update");
  assert.ok(sectionLines(claimed.body).some(text => text.startsWith("✋ You're working on this until")));
  assert.equal(await chooseMore(channel, claimed.body, "release"), 200);
  assert.ok(!sectionLines(calls.at(-1)!.body).some(text => text.startsWith("✋")));
});
