import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { blockLines } from "../support/blocks.ts";
import { cardStrings, signed, startSteve } from "../support/harness.ts";

function shortcut(callback = "steve.waiting", user = "UREVIEW", type = "shortcut") {
  const payload = {
    type, callback_id: callback, trigger_id: "1.2.3", team: { id: "TTEST" }, user: { id: user, username: "person" },
    ...(type === "message_action"
      ? { channel: { id: "C0SHARED" }, message: { ts: "1.1", text: "hello" }, response_url: "https://hooks.slack.com/x" }
      : {}),
  };
  return signed(new URLSearchParams({ payload: JSON.stringify(payload) }).toString(), "application/x-www-form-urlencoded");
}

const opened = (calls: { method: string; body: Record<string, unknown> }[]) => calls.filter(call => call.method === "views.open");

test("the What's waiting shortcut opens a private window with the person's queue, urgent first", async t => {
  const steve = await startSteve(t);
  assert.equal(await steve.deliver(shortcut()), 200);
  assert.deepEqual(steve.turns, []);
  assert.deepEqual(steve.calls.filter(call => call.method.startsWith("chat.")), []);
  const [call] = opened(steve.calls);
  assert.equal(call.body.trigger_id, "1.2.3");
  const view = typeof call.body.view === "string" ? JSON.parse(call.body.view) : call.body.view;
  assert.equal(view.type, "modal");
  const lines = blockLines(view.blocks);
  assert.equal(lines[0], "*3 waiting for you*");
  const urgent = fixture.cards.find(card => card.priority === "urgent" && card.waiting_on === "p-reviewer")!;
  assert.equal(lines[2], urgent.title);
  // The DM link comes from the person's own DM with Steve.
  const button = view.blocks.find((block: { type: string }) => block.type === "actions").elements[0];
  assert.equal(button.url, "https://slack.com/app_redirect?channel=DUREVIEW&team=TTEST");
});

test("the shortcut shows nothing of anyone else's, and an unknown person sees the desk's words", async t => {
  const steve = await startSteve(t);
  await steve.deliver(shortcut("steve.waiting", "ULEGAL"));
  await steve.deliver(shortcut("steve.waiting", "USTRANGER"));
  const [legal, stranger] = opened(steve.calls).map(call =>
    typeof call.body.view === "string" ? JSON.parse(call.body.view) : call.body.view);
  for (const text of cardStrings()) assert.ok(!JSON.stringify(legal).includes(text), text);
  assert.equal(blockLines(legal.blocks)[0], "*Nothing is waiting for you.*");
  assert.match(blockLines(stranger.blocks)[1], /does not know who you are/);
});

test("other shortcuts and message shortcuts do nothing", async t => {
  const steve = await startSteve(t);
  await steve.deliver(shortcut("steve.other"));
  await steve.deliver(shortcut("steve.waiting", "UREVIEW", "message_action"));
  assert.deepEqual(opened(steve.calls), []);
  assert.deepEqual(steve.turns, []);
});
