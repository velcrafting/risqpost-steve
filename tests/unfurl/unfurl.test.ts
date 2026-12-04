import assert from "node:assert/strict";
import { test } from "node:test";
import { UNFURL_OPEN } from "../../agent/lib/unfurl.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { signed, startSteve } from "../support/harness.ts";

const publicUrl = "https://desk.example.test";
const link = (id: string) => `${publicUrl}/desk/cards/${id}`;
const shared = (channel: string, urls: string[], user = "UREVIEW") => ({
  type: "link_shared", user, channel, message_ts: "1796220300.000100", links: urls.map(url => ({ url, domain: "desk.example.test" })),
});
const unfurlsOf = (calls: { method: string; body: Record<string, unknown> }[]) => calls
  .filter(call => call.method === "chat.unfurl")
  .map(call => ({
    channel: call.body.channel, ts: call.body.ts,
    unfurls: typeof call.body.unfurls === "string" ? JSON.parse(call.body.unfurls) : call.body.unfurls,
  }));

test("in the sharer's own DM with Steve, a card link previews the card with Open", async t => {
  const steve = await startSteve(t, { publicUrl });
  const card = fixture.cards.find(card => card.id === "c-101")!;
  assert.equal(await steve.event(shared("DUREVIEW", [link("c-101")])), 200);
  assert.deepEqual(steve.turns, []);
  const [call] = unfurlsOf(steve.calls);
  assert.equal(call.channel, "DUREVIEW");
  assert.equal(call.ts, "1796220300.000100");
  const json = JSON.stringify(call.unfurls[link("c-101")]);
  assert.ok(json.includes(card.title));
  assert.ok(json.includes(UNFURL_OPEN));
});

test("anywhere else, the preview names no card detail, and other links get none", async t => {
  const steve = await startSteve(t, { publicUrl });
  await steve.event(shared("C0SHARED", [link("c-101"), link("c-201"), "https://elsewhere.example.test/x"]));
  const [call] = unfurlsOf(steve.calls);
  assert.deepEqual(Object.keys(call.unfurls), [link("c-101")]);
  const json = JSON.stringify(call.unfurls);
  for (const text of fixture.cards.flatMap(({ title, item, why }) => [title, item.text, why])) assert.ok(!json.includes(text), text);
  assert.match(json, /A decision on the desk/);
  // A DM between two people is not the sharer's DM with Steve.
  await steve.event(shared("DOTHER", [link("c-101")]));
  assert.ok(!JSON.stringify(unfurlsOf(steve.calls)[1].unfurls).includes(fixture.cards[0].title));
});

test("while the link is still in the message box, the preview names no card detail", async t => {
  const steve = await startSteve(t, { publicUrl });
  // Slack sends this before the message exists: channel COMPOSER and an unfurl id.
  await steve.event({ ...shared("COMPOSER", [link("c-101")]), source: "composer", unfurl_id: "U0DRAFT", message_ts: "U0DRAFT.0" });
  const call = steve.calls.find(call => call.method === "chat.unfurl")!;
  assert.equal(call.body.unfurl_id, "U0DRAFT");
  assert.equal(call.body.source, "composer");
  assert.ok(!JSON.stringify(call.body).includes(fixture.cards.find(card => card.id === "c-101")!.title));
});

test("a link to a card the sharer can't see, or from someone unknown, is not unfurled", async t => {
  const steve = await startSteve(t, { publicUrl });
  await steve.event(shared("DUREVIEW", [link("c-201")]));
  await steve.event(shared("DUSTRANGER", [link("c-101")], "USTRANGER"));
  assert.deepEqual(unfurlsOf(steve.calls), []);
});

test("Open on a link preview sends the card to the clicker's DM without ticking the sharer's message", async t => {
  const steve = await startSteve(t, { publicUrl });
  const payload = {
    type: "block_actions", team: { id: "TTEST" }, user: { id: "UREVIEW" },
    channel: { id: "DUREVIEW" }, container: { type: "message_attachment", message_ts: "1796220300.000100", channel_id: "DUREVIEW" },
    message: { ts: "1796220300.000100" }, response_url: "https://hooks.slack.com/actions/TTEST/1/test", trigger_id: "1.2.3",
    actions: [{ action_id: UNFURL_OPEN, value: JSON.stringify({ c: "c-101", v: "1" }), type: "button" }],
  };
  // Use the card's own encoding rather than guessing it.
  const { encodeCardRef } = await import("../../agent/lib/card-actions.ts");
  payload.actions[0].value = encodeCardRef({ cardId: "c-101", version: "1" });
  assert.equal(await steve.deliver(signed(new URLSearchParams({ payload: JSON.stringify(payload) }).toString(), "application/x-www-form-urlencoded")), 200);
  const sent = steve.calls.find(call => call.method === "chat.postMessage")!;
  assert.ok(sent, "the card was sent");
  assert.ok(!JSON.stringify(sent.body).includes("1796220300.000100"), "no digest reference to the sharer's message");
});
