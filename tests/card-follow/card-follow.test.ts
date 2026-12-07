/**
 * Decision 79: cards redraw where they are shown when the desk changes them,
 * and Steve tells the people who follow a card when it moves.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CARD_ACTIONS } from "../../agent/lib/card-actions.ts";
import { followChange } from "../../agent/lib/card-follow.ts";
import { addPlace, follow, memoryTrailStore, readTrail, setTrailStore, TRAIL_DAYS } from "../../agent/lib/card-trail.ts";
import { startSteve, signingSecret } from "../support/harness.ts";
import { signSlackAction } from "../support/sign-slack.ts";

const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const digestTs = "1796220120.000001";
const cardTs = "1796220200.000001";

async function setup(t: TestContext) {
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const steve = await startSteve(t, { actors: { [reviewer]: "p-reviewer", [approver]: "p-approver" } });
  const click = (actionId: string, value: unknown, extra: Record<string, unknown> = {}) =>
    steve.deliver(signSlackAction(signingSecret, { actionId, value: JSON.stringify(value), ...extra }));
  // What Steve sends to Slack after a desk change.
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  const request = async (method: string, body: unknown) => {
    sent.push({ method, body: body as Record<string, unknown> });
    return { ok: true, ts: "1796220300.000001" };
  };
  const desk = async (path: string, actor: string, body?: unknown) =>
    (await steve.deskWrite(path, actor, body)).json() as Promise<Record<string, unknown>>;
  return { steve, click, sent, request, desk };
}

const text = (body: Record<string, unknown>) => JSON.stringify(body);

test("a card opened in a DM redraws there when the desk changes it elsewhere", async t => {
  const { click, sent, request, desk } = await setup(t);
  assert.equal(await click(CARD_ACTIONS.open, { cardId: "c-103", version: "1" }, { messageTs: digestTs }), 200);
  assert.deepEqual((await readTrail("c-103")).places.map(({ channel, ts, actor, digestTs }) => ({ channel, ts, actor, digestTs })),
    [{ channel: "DTEST", ts: cardTs, actor: reviewer, digestTs }]);

  // The reviewer claims it from another surface; Steve hears of it and redraws the DM card.
  await desk("/v1/cards/c-103/claim", reviewer);
  assert.deepEqual(await followChange("c-103", request), ["redrawn"]);
  assert.deepEqual(sent.map(({ method, body }) => [method, body.channel, body.ts]), [["chat.update", "DTEST", cardTs]]);
  assert.match(text(sent[0].body), /You're working on this until/);
  // The redrawn buttons still carry the digest, so a settle can tick it.
  assert.match(text(sent[0].body), new RegExp(digestTs.replace(".", "\\.")));
});

test("passing a card on follows it: the approver's answer comes back in the card's thread, once", async t => {
  const { steve, click, sent, request, desk } = await setup(t);
  await click(CARD_ACTIONS.open, { cardId: "c-103", version: "1" }, { messageTs: digestTs });
  assert.equal(await click(CARD_ACTIONS.decide, { cardId: "c-103", version: "1", choiceId: "a" },
    { messageTs: cardTs, label: "Approve 1" }), 200);
  // The settled line says Steve is following, and the settled message is no longer redrawn.
  const settled = steve.calls.find(call => call.method === "chat.update" && call.body.ts === cardTs)!;
  assert.match(text(settled.body as never), /I'll tell you in this thread when it moves/);
  const trail = await readTrail("c-103");
  assert.deepEqual(trail.places, []);
  assert.deepEqual(trail.followers.map(({ actor, channel, threadTs, personId }) => ({ actor, channel, threadTs, personId })),
    [{ actor: reviewer, channel: "DTEST", threadTs: cardTs, personId: "p-reviewer" }]);

  // The reviewer's own action isn't news to them.
  assert.deepEqual(await followChange("c-103", request), ["quiet"]);
  assert.equal(sent.length, 0);

  // The approver approves at the desk.
  const { desk: client } = await import("../../agent/lib/desk-client.ts");
  const card = await client.getCard(approver, "c-103");
  const receipt = await desk("/v1/cards/c-103/decisions", approver, { version: card.version, choice_id: "a" });
  assert.equal(receipt.outcome, "done");
  assert.deepEqual(await followChange("c-103", request), ["told"]);
  assert.deepEqual(sent.map(({ method, body }) => [method, body.channel, body.thread_ts]), [["chat.postMessage", "DTEST", cardTs]]);
  assert.match(text(sent[0].body), /🔔 \*A thank-you from a long-time customer\*\\n.*Ilya Brandt/);
  // Only the approver's step is news: the reviewer's own hand-off is not repeated.
  assert.doesNotMatch(text(sent[0].body), /Mara Quill/);
  // The card is done, so the follow ends, and a repeat delivery says nothing more.
  assert.deepEqual((await readTrail("c-103")).followers, []);
  assert.deepEqual(await followChange("c-103", request), []);
  assert.equal(sent.length, 1);
});

test("Watch follows a card from its own button, and says so in the card's thread", async t => {
  const { steve, click } = await setup(t);
  const value = JSON.stringify({ c: "c-101", v: "1", a: "watch" });
  assert.equal(await steve.deliver(signSlackAction(signingSecret, {
    actionId: `${CARD_ACTIONS.more}.watch`, value, messageTs: cardTs,
  })), 200);
  const [watcher] = (await readTrail("c-101")).followers;
  assert.equal(watcher.actor, reviewer);
  assert.equal(watcher.threadTs, cardTs);
  const line = steve.calls.find(call => call.method === "chat.postMessage" && call.body.thread_ts === cardTs);
  assert.match(text(line!.body as never), /Watching\. I'll tell you here when this card moves\./);
  void click;
});

test("a held card stays watched: a hold can be undone", async t => {
  const { steve, request, desk } = await setup(t);
  await steve.deliver(signSlackAction(signingSecret, {
    actionId: `${CARD_ACTIONS.more}.watch`, value: JSON.stringify({ c: "c-101", v: "1", a: "watch" }), messageTs: cardTs,
  }));
  // The watcher holds it from another surface; the watch outlives the hold.
  const receipt = await desk("/v1/cards/c-101/actions", reviewer, { version: "1", action: "hold", note: "Waiting on the customer." });
  assert.equal(receipt.outcome, "held");
  assert.deepEqual(await followChange("c-101", request), ["quiet"]);
  assert.equal((await readTrail("c-101")).followers.length, 1);
});

test("a card that leaves someone's sight is said once and dropped; old entries expire", async t => {
  const { sent, request } = await setup(t);
  // The reviewer can't see c-201: their place and follow end after one notice.
  await addPlace("c-201", { channel: "DTEST", ts: cardTs, actor: reviewer });
  await follow("c-201", { actor: reviewer, userId: "UREVIEW", channel: "DTEST", threadTs: cardTs, since: "2026-12-02T00:00:00Z" });
  assert.deepEqual(await followChange("c-201", request), ["gone", "gone"]);
  assert.match(text(sent[0].body), /no longer available to you/);
  assert.deepEqual(await readTrail("c-201"), { places: [], followers: [], results: [] });

  const now = Date.now();
  await addPlace("c-101", { channel: "DTEST", ts: cardTs, actor: reviewer }, now);
  assert.equal((await readTrail("c-101", now + (TRAIL_DAYS * 24 - 1) * 3_600_000)).places.length, 1);
  assert.equal((await readTrail("c-101", now + TRAIL_DAYS * 24 * 3_600_000 + 1)).places.length, 0);
});
