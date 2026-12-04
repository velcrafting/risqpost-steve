import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_ACTIONS } from "../../agent/lib/card-actions.ts";
import { blockLines } from "../support/blocks.ts";
import { cardStrings, startSteve } from "../support/harness.ts";
import { signSlackAction } from "../support/sign-slack.ts";

const mention = (channel: string, user = "UREVIEW") => ({
  type: "app_mention", channel, user, ts: "1796220120.000005", text: "<@USTEVE> what's waiting for me?",
});

/** Leave out eve's own "Thinking…" thread status. */
const sent = <T extends { method: string }>(calls: T[]) => calls.filter(call => call.method !== "assistant.threads.setStatus");

function sharedCalls(calls: { method: string; body: Record<string, unknown> }[], channel: string) {
  return sent(calls).filter(call => call.body.channel === channel && call.method !== "chat.postEphemeral");
}

for (const channel of ["CTEAM", "GGROUP"]) {
  test(`a mention in ${channel.startsWith("C") ? "a channel" : "a group DM"} gets counts only; the cards go to the DM`, async t => {
    const steve = await startSteve(t);
    assert.equal(await steve.event(mention(channel)), 200);
    assert.deepEqual(steve.turns, [], "no model turn in a shared conversation");

    const shared = sharedCalls(steve.calls, channel);
    assert.deepEqual(shared.map(call => call.method), ["chat.postMessage"]);
    assert.equal(shared[0].body.thread_ts, "1796220120.000005");
    const [line] = blockLines(shared[0].body.blocks as never);
    assert.match(line, /^<@UREVIEW> 3 waiting for you, 1 urgent\. The oldest (?:is|was) due <!date\^\d+\^[^>]+>, in your local time\. Sent to your DM\.$/);

    // No card content reaches the shared conversation, in blocks or in notification text.
    const sharedText = JSON.stringify(shared);
    for (const text of cardStrings()) assert.ok(!sharedText.includes(text), "leaked: " + text);
    assert.doesNotMatch(sharedText, new RegExp(CARD_ACTIONS.open.replaceAll(".", "\\.")));

    // The digest, with its Open buttons, goes to the person's DM.
    const dm = steve.calls.filter(call => call.method === "chat.postMessage" && call.body.channel === "DUREVIEW");
    assert.equal(dm.length, 1);
    assert.match(String(dm[0].body.text), /^3 waiting for you\n/);
  });
}

test("a mention from someone the desk doesn't know is answered privately, with nothing in the channel", async t => {
  const steve = await startSteve(t);
  await steve.event(mention("CTEAM", "USTRANGER"));
  assert.deepEqual(steve.turns, []);
  assert.deepEqual(sent(steve.calls).map(({ method, body }) => [method, body.user]), [["chat.postEphemeral", "USTRANGER"]]);
});

test("a person with nothing waiting is told so in the channel, and gets no DM", async t => {
  const steve = await startSteve(t, { actors: { "slack:TTEST:UREVIEW": "p-legal" } });
  await steve.event(mention("CTEAM"));
  assert.deepEqual(sent(steve.calls).map(({ method, body }) => [method, body.channel]), [["chat.postMessage", "CTEAM"]]);
  assert.deepEqual(blockLines(sent(steve.calls)[0].body.blocks as never), ["<@UREVIEW> nothing is waiting for you."]);
});

test("a mention in a DM still starts a conversation turn", async t => {
  const steve = await startSteve(t);
  await steve.event(mention("DUREVIEW"));
  assert.equal(steve.turns.length, 1);
});

test("Open clicked in a shared conversation sends the card to the clicker's DM, not the channel", async t => {
  const steve = await startSteve(t);
  await steve.deliver(signSlackAction("slack-test-signature", {
    actionId: CARD_ACTIONS.open, value: JSON.stringify({ cardId: "c-103", version: "1" }), channelId: "CTEAM",
  }));
  assert.deepEqual(steve.calls.map(({ method, body }) => [method, body.channel ?? body.users, body.user]), [
    ["conversations.open", "UREVIEW", undefined],
    ["chat.postMessage", "DUREVIEW", undefined],
    ["chat.postEphemeral", "CTEAM", "UREVIEW"],
  ]);
  assert.equal(steve.calls[2].body.text, "Sent to your DM.");
});

test("a DM still starts a conversation turn now that Steve also handles other events", async t => {
  const steve = await startSteve(t);
  await steve.event({ type: "message", channel_type: "im", channel: "DUREVIEW", user: "UREVIEW", ts: "1796220120.000007", text: "hello" });
  assert.equal(steve.turns.length, 1);
});
