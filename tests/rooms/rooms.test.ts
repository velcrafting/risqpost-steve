/**
 * Decision 80: rooms. The desk says which rooms exist and which cards go there;
 * Steve creates private channels when a manager asks, invites the desk's
 * members, and shows a card whole only if everyone in the channel may see it.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CARD_ACTIONS } from "../../agent/lib/card-actions.ts";
import { botRequest, followChange } from "../../agent/lib/card-follow.ts";
import { addPlace, memoryTrailStore, readTrail, setTrailStore } from "../../agent/lib/card-trail.ts";
import { alertOwner, ROOM_ACTIONS, syncRooms } from "../../agent/lib/rooms.ts";
import { cardStrings, signingSecret, startSteve } from "../support/harness.ts";
import { signSlackAction } from "../support/sign-slack.ts";

const lead = "slack:TTEST:ULEAD";
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const legal = "slack:TTEST:ULEGAL";
const responseUrl = "https://hooks.slack.com/actions/TTEST/1/rooms";

/** A small Slack that remembers the channels Steve creates and who is in them. */
function slackWorld() {
  const names = new Map<string, string>();
  const members = new Map<string, Set<string>>();
  let ts = 0;
  const reply = (method: string, body: Record<string, unknown>): Record<string, unknown> => {
    switch (method) {
      case "auth.test": return { ok: true, user_id: "USTEVE", team_id: "TTEST" };
      case "conversations.list":
        return { ok: true, channels: [...names].map(([name, id]) => ({ id, name })), response_metadata: { next_cursor: "" } };
      case "conversations.create": {
        const name = String(body.name);
        const id = `G${names.size + 1}`;
        names.set(name, id);
        members.set(id, new Set(["USTEVE"]));
        return { ok: true, channel: { id, name } };
      }
      case "conversations.members": return { ok: true, members: [...members.get(String(body.channel)) ?? []] };
      case "conversations.invite":
        for (const user of String(body.users).split(",")) members.get(String(body.channel))?.add(user);
        return { ok: true };
      case "conversations.open": return { ok: true, channel: { id: "D" + body.users } };
      default: return { ok: true, ts: `1796300000.${String(++ts).padStart(6, "0")}` };
    }
  };
  return { names, members, reply };
}

async function setup(t: TestContext) {
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const world = slackWorld();
  const steve = await startSteve(t, {
    actors: { [lead]: "p-lead", [reviewer]: "p-reviewer", [approver]: "p-approver", [legal]: "p-legal" },
    reply: world.reply,
  });
  return { steve, world };
}

const text = (value: unknown) => JSON.stringify(value);
type Call = { method: string; body: Record<string, unknown> };
/** The room's own messages: the cards, not the replies in their threads. */
const inChannel = (calls: Call[], channel: string) =>
  calls.filter(({ method, body }) => method === "chat.postMessage" && body.channel === channel && !body.thread_ts);
/** The one-time "now waits on you" pings, in the cards' threads. */
const pings = (calls: Call[], channel: string) =>
  calls.filter(({ method, body }) => method === "chat.postMessage" && body.channel === channel && body.thread_ts)
    .map(({ body }) => [body.thread_ts, body.text]);

test("/steve rooms lists the desk's rooms, and offers set-up only to a manager", async t => {
  const { steve } = await setup(t);
  await steve.command("rooms", { user: "UREVIEW" });
  const forReviewer = text(steve.responses.at(-1)!.body);
  for (const name of ["steve-customer-care", "steve-voice-and-social", "steve-escalations", "steve-report"]) {
    assert.match(forReviewer, new RegExp(`#${name} \\(not set up\\)`));
  }
  assert.doesNotMatch(forReviewer, new RegExp(ROOM_ACTIONS.setup.replace(".", "\\.")));
  assert.match(forReviewer, /Only someone the desk names as a room manager/);

  await steve.command("rooms", { user: "ULEAD" });
  assert.match(text(steve.responses.at(-1)!.body), /steve\.rooms\.setup/);
});

test("Set up rooms creates private channels, invites the desk's members, and keeps cards to those who may see them", async t => {
  const { steve, world } = await setup(t);
  assert.equal(await steve.deliver(signSlackAction(signingSecret, {
    actionId: ROOM_ACTIONS.setup, value: "setup", userId: "ULEAD", channelId: "C0SHARED", responseUrl,
  })), 200);

  const created = steve.calls.filter(({ method }) => method === "conversations.create").map(({ body }) => [body.name, body.is_private]);
  assert.deepEqual(created, [
    ["steve-customer-care", "true"], ["steve-voice-and-social", "true"], ["steve-escalations", "true"], ["steve-report", "true"],
  ]);
  const care = world.names.get("steve-customer-care")!;
  const voice = world.names.get("steve-voice-and-social")!;
  const escalations = world.names.get("steve-escalations")!;
  const report = world.names.get("steve-report")!;
  assert.deepEqual([...world.members.get(care)!].sort(), ["UAPPROVE", "ULEAD", "UREVIEW", "USTEVE"]);
  assert.deepEqual([...world.members.get(escalations)!].sort(), ["UAPPROVE", "ULEAD", "ULEGAL", "USTEVE"]);
  assert.ok(steve.calls.some(({ method, body }) => method === "conversations.setPurpose" && body.channel === care));

  // Everyone in the care room may see both of its cards: they go in whole, with no Approve button.
  const careCards = inChannel(steve.calls, care);
  assert.equal(careCards.length, 2);
  assert.match(text(careCards[0].body), /A customer asks when the delayed order ships/);
  for (const { body } of careCards) {
    assert.doesNotMatch(text(body), /steve\.card\.decide/);
    assert.match(text(body), /Open in my DM/);
  }
  // One card in the voice room is for its owner only: the room gets a locked line and nothing from it.
  const voiceCards = inChannel(steve.calls, voice);
  assert.equal(voiceCards.length, 3);
  const locked = voiceCards.filter(({ body }) => /🔒/.test(text(body)));
  assert.equal(locked.length, 1);
  for (const value of cardStrings()) assert.equal(text(locked[0].body).includes(value), false, value);
  // The urgent card also goes to escalations; the report room gets numbers.
  assert.equal(inChannel(steve.calls, escalations).length, 1);
  assert.match(text(inChannel(steve.calls, report)[0].body), /The desk now/);
  assert.match(text(steve.responses.at(-1)!.body), /created, 3 invited, 2 cards in, 1 locked/);
  // Each whole card that waits on someone here pings them once, in its own thread; a locked card pings nobody.
  const waits = (user: string) => `<@${user}> this card now waits on you. Open it to act in your DM.`;
  assert.deepEqual(pings(steve.calls, care), [[(await readTrail("c-101")).places[0].ts, waits("UREVIEW")], [pings(steve.calls, care)[1][0], waits("ULEAD")]]);
  assert.equal(pings(steve.calls, voice).length, 2);
  assert.equal(steve.responses.at(-1)!.body.replace_original, true);

  // Each room card is a place in the card's trail, drawn for the room.
  assert.deepEqual((await readTrail("c-101")).places.map(({ channel, actor }) => [channel, actor]), [[care, "room:room-care"]]);

  // A second run adds nothing.
  const before = steve.calls.length;
  await steve.deliver(signSlackAction(signingSecret, {
    actionId: ROOM_ACTIONS.setup, value: "setup", userId: "ULEAD", channelId: "C0SHARED", responseUrl,
  }));
  const again = steve.calls.slice(before);
  assert.equal(again.filter(({ method }) => method === "conversations.create" || method === "conversations.invite").length, 0);
  assert.equal(again.filter(({ method, body }) => method === "chat.postMessage" && body.channel !== report).length, 0);
  assert.match(text(steve.responses.at(-1)!.body), /already there/);
});

test("only a manager can set rooms up", async t => {
  const { steve } = await setup(t);
  await steve.deliver(signSlackAction(signingSecret, { actionId: ROOM_ACTIONS.setup, value: "setup", userId: "UREVIEW", responseUrl }));
  assert.equal(steve.calls.filter(({ method }) => method === "conversations.create").length, 0);
  assert.match(text(steve.responses.at(-1)!.body), /doesn't list you as a manager/);
});

test("someone the desk doesn't know joins a room: the next change locks its cards", async t => {
  const { steve, world } = await setup(t);
  await steve.deliver(signSlackAction(signingSecret, { actionId: ROOM_ACTIONS.setup, value: "setup", userId: "ULEAD", responseUrl }));
  const care = world.names.get("steve-customer-care")!;
  const [place] = (await readTrail("c-101")).places;
  world.members.get(care)!.add("UOUTSIDE");

  await steve.deskWrite("/v1/cards/c-101/claim", reviewer, undefined);
  const before = steve.calls.length;
  assert.deepEqual(await followChange("c-101", botRequest), ["redrawn"]);
  const [redraw] = steve.calls.slice(before).filter(({ method }) => method === "chat.update");
  assert.equal(redraw.body.ts, place.ts);
  assert.match(text(redraw.body), /🔒/);
  for (const value of cardStrings()) assert.equal(text(redraw.body).includes(value), false, value);

  // Their Open asks the desk as them; the room's message is left alone.
  const opened = steve.calls.length;
  await steve.deliver(signSlackAction(signingSecret, {
    actionId: CARD_ACTIONS.open, value: JSON.stringify({ cardId: "c-101", version: "2" }), userId: "UOUTSIDE", channelId: care, messageTs: place.ts,
  }));
  const after = steve.calls.slice(opened);
  assert.equal(after.some(({ method }) => method === "chat.update"), false);
  assert.ok(after.some(({ method, body }) => method === "chat.postEphemeral" && body.user === "UOUTSIDE"));
});

test("an escalated card goes into the escalations room after the change", async t => {
  const { steve, world } = await setup(t);
  await steve.deliver(signSlackAction(signingSecret, { actionId: ROOM_ACTIONS.setup, value: "setup", userId: "ULEAD", responseUrl }));
  const escalations = world.names.get("steve-escalations")!;
  const care = world.names.get("steve-customer-care")!;
  assert.equal(inChannel(steve.calls, escalations).length, 1);

  const escalated = await (await steve.deskWrite("/v1/cards/c-101/actions", reviewer, { version: "1", action: "escalate", reason_id: "r-lead" })).json() as { outcome: string };
  assert.equal(escalated.outcome, "escalated");
  assert.deepEqual(await syncRooms(botRequest, { cardId: "c-101" }), ["already", "placed"]);
  assert.equal(inChannel(steve.calls, escalations).length, 2);
  assert.match(text(inChannel(steve.calls, escalations)[1].body), /A customer asks when the delayed order ships/);
  // Once there, it stays one message.
  assert.deepEqual(await syncRooms(botRequest, { cardId: "c-101" }), ["already", "already"]);

  // The new owner hears it once in each room; a redraw with the same owner, and a canvas refresh, ping nobody.
  const waits = (user: string) => `<@${user}> this card now waits on you. Open it to act in your DM.`;
  assert.deepEqual(pings(steve.calls, escalations).at(-1)![1], waits("ULEAD"));
  const [place] = (await readTrail("c-101")).places.filter(entry => entry.channel === care);
  await followChange("c-101", botRequest);
  assert.deepEqual(pings(steve.calls, care).at(-1), [place.ts, waits("ULEAD")]);
  const told = steve.calls.length;
  await followChange("c-101", botRequest);
  await syncRooms(botRequest, { cardId: "c-101" });
  assert.equal(steve.calls.slice(told).filter(({ method, body }) => method === "chat.postMessage" && body.thread_ts).length, 0);
});

test("a room message from before Steve kept owners is recorded without a ping; a new owner after that is pinged once", async t => {
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const sent: Call[] = [];
  const request = (async (method: string, body: Record<string, unknown>) => {
    sent.push({ method, body });
    return { ok: true };
  }) as never;
  const place = { channel: "G1", ts: "1.000001", actor: "room:room-care" };
  await addPlace("c-9", place);
  assert.equal(await alertOwner(request, "c-9", place, "UREVIEW", undefined), "noted");
  assert.equal(sent.length, 0);
  const known = (await readTrail("c-9")).places[0].owner;
  assert.equal(known, "UREVIEW");
  assert.equal(await alertOwner(request, "c-9", place, "UREVIEW", known), "quiet");
  assert.equal(await alertOwner(request, "c-9", place, "ULEAD", known), "alerted");
  assert.deepEqual(sent.map(({ body }) => [body.thread_ts, body.text]), [["1.000001", "<@ULEAD> this card now waits on you. Open it to act in your DM."]]);
  // Nobody to wait on: nothing to say, but the room's record moves on.
  assert.equal(await alertOwner(request, "c-9", place, "", "ULEAD"), "noted");
  assert.equal(sent.length, 1);
});
