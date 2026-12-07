/**
 * Decision 88: Steve's HQ, room topics, bookmarks, Request to join and the
 * welcome DM. Expected results come from the decision and the fixture.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { botRequest } from "../../agent/lib/card-follow.ts";
import { memoryTrailStore, setTrailStore } from "../../agent/lib/card-trail.ts";
import { levelOfTopic, refreshCommandCenters, roomTopic } from "../../agent/lib/command-center.ts";
import type { Card, Room } from "../../agent/lib/desk-types.ts";
import { drawWelcome, HUB_ACTIONS, HUB_NAME } from "../../agent/lib/hub.ts";
import { ROOM_ACTIONS } from "../../agent/lib/rooms.ts";
import { signingSecret, startSteve } from "../support/harness.ts";
import { signSlackAction } from "../support/sign-slack.ts";
import { slackWorld } from "../support/slack-world.ts";

const lead = "slack:TTEST:ULEAD";
const owner = "slack:TTEST:UOWNER";
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const legal = "slack:TTEST:ULEGAL";
const now = Date.parse("2026-12-02T14:02:00Z");
const responseUrl = "https://hooks.slack.com/actions/TTEST/1/hub";
const text = (value: unknown) => JSON.stringify(value);

async function setUp(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now });
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const world = slackWorld();
  const steve = await startSteve(t, {
    actors: { [lead]: "p-lead", [owner]: "p-owner", [reviewer]: "p-reviewer", [approver]: "p-approver", [legal]: "p-legal" },
    reply: world.reply, now, env: { SLACK_APP_ID: "A0STEVE" },
  });
  await steve.deliver(signSlackAction(signingSecret, { actionId: ROOM_ACTIONS.setup, value: "setup", userId: "ULEAD", responseUrl }));
  return { steve, world };
}

test("setting rooms up gives each room a live topic line", async t => {
  const { world } = await setUp(t);
  assert.equal(world.byName("steve-escalations")!.topic, "🔴 Hot · urgent waiting");
  assert.equal(world.byName("steve-customer-care")!.topic, "🟢 Calm");
  assert.equal(world.byName("steve-report")!.topic, "", "a report room keeps its own topic");
});

// Decision 98: Slack shows a line for every topic change, so the topic changes only with the room's level.
test("a change that keeps the room's level sets no topic, and decision 88's topics are read by their level", async t => {
  const { steve, world } = await setUp(t);
  const topics = () => steve.calls.filter(({ method }) => method === "conversations.setTopic").length;
  const before = topics();
  // Minutes pass and the oldest card ages: nothing to say in the channel.
  t.mock.timers.setTime(now + 2 * 60_000);
  await refreshCommandCenters(botRequest, new Date(now + 2 * 60_000), { topic: true });
  assert.equal(topics(), before);
  // A topic from before decision 98 at the same level is left as it is.
  world.byName("steve-escalations")!.topic = ":red_circle: 1 urgent · oldest 5m";
  await refreshCommandCenters(botRequest, new Date(now + 2 * 60_000), { topic: true });
  assert.equal(topics(), before);
  assert.equal(levelOfTopic("🔴 3 waiting · oldest 2h"), "hot");
  assert.equal(levelOfTopic("🟢 2 waiting · oldest 30m"), "calm");
  assert.equal(levelOfTopic("🟢 Inbox zero"), "zero");
  assert.equal(levelOfTopic("Something a person typed"), undefined);
});

test("/steve hub makes a public lobby with the directory, join buttons and the same bookmarks in every room", async t => {
  const { steve, world } = await setUp(t);
  await steve.command("hub", { user: "UREVIEW" });
  assert.match(text(steve.responses.at(-1)!.body), /Only someone the desk names as a room manager/);
  assert.equal(world.byName(HUB_NAME), undefined);

  await steve.command("hub", { user: "ULEAD" });
  const hub = world.byName(HUB_NAME)!;
  assert.equal(hub.isPrivate, false);
  assert.match(hub.purpose, /Steve's HQ/);
  assert.deepEqual([...world.members.get(hub.id)!].sort(), ["UAPPROVE", "ULEAD", "ULEGAL", "UOWNER", "UREVIEW", "USTEVE"]);

  const directory = world.canvases.get(hub.canvas!)!.markdown;
  // Slack shows the tab's title ("Steve HQ") above the canvas, so Steve adds no heading of his own.
  assert.equal(hub.tabs![0].label, "Steve HQ");
  assert.doesNotMatch(directory, /^# /m);
  const escalations = world.byName("steve-escalations")!;
  assert.match(directory, new RegExp(`\\| !\\[\\]\\(#${escalations.id}\\) \\| High priority[^|]+\\| Escalations \\| 3 \\| 🔴 Hot · 1 waiting \\|`));
  assert.match(directory, /📊 Numbers/);
  assert.match(directory, /Filed by Steve\. Blessed by St\. Eve\./);

  const joins = steve.calls.filter(({ method, body }) => method === "chat.postMessage" && body.channel === hub.id);
  assert.equal(joins.length, 1);
  assert.equal((text(joins[0].body).match(new RegExp(HUB_ACTIONS.join.replace(/\./g, "\\."), "g")) ?? []).length, 4);
  // The hub bookmarks its join list, so Steve finds it again from Slack.
  const joinMark = world.bookmarks.get(hub.id)!.find(mark => mark.title === "Request to join")!;
  assert.match(joinMark.link, new RegExp(`/archives/${hub.id}/p\\d{16}$`));

  for (const name of ["steve-customer-care", "steve-voice-and-social", "steve-escalations", "steve-report"]) {
    const room = world.byName(name)!;
    const marks = world.bookmarks.get(room.id)!;
    assert.deepEqual(marks.map(mark => mark.title), ["My queue", "Command center", "Log · /steve log", "Brief · /steve brief", "Steve HQ"], name);
    assert.equal(marks[1].link, `https://app.slack.com/docs/TTEST/${room.canvas}`);
    assert.equal(marks[0].link, "https://slack.com/app_redirect?app=A0STEVE&team=TTEST");
  }

  // A second run adds no bookmark and no channel.
  const before = steve.calls.length;
  await steve.command("hub", { user: "ULEAD" });
  const again = steve.calls.slice(before);
  assert.equal(again.filter(({ method }) => method === "bookmarks.add" || method === "conversations.create").length, 0);
  // It redraws the join list where it is instead of posting another.
  assert.equal(again.filter(({ method, body }) => method === "chat.postMessage" && body.channel === hub.id).length, 0);
  const redrawn = again.filter(({ method, body }) => method === "chat.update" && body.channel === hub.id);
  assert.equal(redrawn.length, 1);
  assert.equal(`p${String(redrawn[0].body.ts).replace(".", "")}`, joinMark.link.split("/").at(-1));
  assert.match(text(redrawn[0].body), /Request to join/);
  assert.match(text(steve.responses.at(-1)!.body), /up to date/);
});

test("Request to join asks the desk, and Steve invites on its yes", async t => {
  const { steve, world } = await setUp(t);
  const care = world.byName("steve-customer-care")!;
  assert.equal(world.members.get(care.id)!.has("ULEGAL"), false);
  await steve.deliver(signSlackAction(signingSecret, { actionId: HUB_ACTIONS.join, value: "room-care", userId: "ULEGAL", channelId: "C0HUB", responseUrl }));
  assert.equal(world.members.get(care.id)!.has("ULEGAL"), true);
  assert.match(text(steve.responses.at(-1)!.body), new RegExp(`You're in <#${care.id}>`));
  // The answer is the clicker's alone; the shared join message stays for everyone.
  assert.equal((steve.responses.at(-1)!.body as { replace_original?: boolean }).replace_original, false);
  // The desk lists them in the room from then on.
  const { rooms } = await steve.deskRead("/v1/rooms", lead) as { rooms: Room[] };
  assert.ok(rooms.find(room => room.id === "room-care")!.members.includes(legal));

  await steve.deliver(signSlackAction(signingSecret, { actionId: HUB_ACTIONS.join, value: "room-nowhere", userId: "ULEGAL", channelId: "C0HUB", responseUrl }));
  assert.match(text(steve.responses.at(-1)!.body), /This room was not found/);
});

test("someone joining a room gets a welcome DM tailored to what the desk says they are there for", async t => {
  const { steve, world } = await setUp(t);
  const care = world.byName("steve-customer-care")!;
  await steve.event({ type: "member_joined_channel", user: "ULEGAL", channel: care.id });
  const toLegal = steve.calls.find(({ method, body }) => method === "chat.postMessage" && body.channel === "DULEGAL")!;
  assert.match(text(toLegal.body), /Welcome to <#G\d+>/);
  assert.match(text(toLegal.body), /You decide each one in your DM/);
  assert.match(text(toLegal.body), /Nothing in this room waits on you now/);

  await steve.event({ type: "member_joined_channel", user: "ULEAD", channel: care.id });
  const toLead = steve.calls.find(({ method, body }) => method === "chat.postMessage" && body.channel === "DULEAD")!;
  assert.match(text(toLead.body), /You manage this room/);
  assert.match(text(toLead.body), /1 of this room's cards waits on you now/, "c-104 waits on the lead");

  // Steve joining, or a channel that isn't a room, sends nothing.
  const before = steve.calls.length;
  await steve.event({ type: "member_joined_channel", user: "USTEVE", channel: care.id });
  await steve.event({ type: "member_joined_channel", user: "ULEGAL", channel: "C0ELSEWHERE" });
  assert.equal(steve.calls.slice(before).filter(({ method }) => method === "chat.postMessage").length, 0);
});

test("topic lines and the executive's welcome, drawn from nothing", () => {
  const at = new Date(now);
  const seen = (priority: Card["priority"], arrived: number) => ({ priority, due_at: null, item: { text: "", at: new Date(now - arrived * 60_000).toISOString() } }) as unknown as Card;
  assert.equal(roomTopic({ rows: [] }, at), "🟢 Inbox zero");
  assert.equal(roomTopic({ rows: [{ id: "a", card: null, seen: seen("urgent", 42) }, { id: "b", card: null, seen: seen("urgent", 3) }, { id: "c", card: null, seen: seen("normal", 1) }] }, at), "🔴 Hot · urgent waiting");
  assert.equal(roomTopic({ rows: [1, 2, 3].map(n => ({ id: String(n), card: null, seen: seen("normal", 125) })) }, at), "🟠 Busy");
  const room = { id: "r", name: "steve-room", purpose: "A room.", kind: "topic", members: [], managers: [], card_ids: [] } as Room;
  assert.match(text(drawWelcome(room, "G1", "executive", 0)), /You're here as an executive/);
});
