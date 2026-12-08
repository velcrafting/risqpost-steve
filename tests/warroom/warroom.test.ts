/**
 * Decision 86: war-room mode. Expected results come from the decision, the
 * fixture's war room (wr-cedarline, crisis card c-102) and the room rule.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { botRequest } from "../../agent/lib/card-follow.ts";
import { memoryTrailStore, readTrail, setTrailStore } from "../../agent/lib/card-trail.ts";
import type { WarRoom } from "../../agent/lib/desk-types.ts";
import { topicText } from "../../agent/lib/canvas.ts";
import { elapsed, liveClock, liveTopic, pickWarRoom, syncWarRooms, WARROOM_ACTIONS, WARROOM_PURPOSE, warRoomName } from "../../agent/lib/warroom.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { signingSecret, startSteve } from "../support/harness.ts";
import { signSlackAction } from "../support/sign-slack.ts";
import { slackWorld } from "../support/slack-world.ts";

const lead = "slack:TTEST:ULEAD";
const owner = "slack:TTEST:UOWNER";
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const legal = "slack:TTEST:ULEGAL";
const now = Date.parse("2026-12-02T14:02:00Z");
const name = "warroom-cedarline-20261202";
const text = (value: unknown) => JSON.stringify(value);

async function setUp(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now });
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const world = slackWorld({ created: now / 1000 });
  const steve = await startSteve(t, {
    actors: { [lead]: "p-lead", [owner]: "p-owner", [reviewer]: "p-reviewer", [approver]: "p-approver", [legal]: "p-legal" },
    reply: world.reply, now,
  });
  const canvas = () => world.canvases.get(world.byName(name)!.canvas!)!.markdown;
  return { steve, world, canvas };
}

test("only a manager the desk names opens a war room with /steve warroom", async t => {
  const { steve, world } = await setUp(t);
  await steve.command("warroom cedarline", { user: "UREVIEW" });
  assert.match(text(steve.responses.at(-1)!.body), /Only a manager the desk names can open a war room/);
  assert.equal(world.byName(name), undefined);

  await steve.command("warroom cedarline", { user: "ULEAD" });
  const room = world.byName(name)!;
  assert.ok(room, "a dated private channel");
  assert.equal(room.isPrivate, true);
  assert.equal(room.purpose, WARROOM_PURPOSE);
  assert.equal(WARROOM_PURPOSE, "Under the protection of St. Eve, patron saint of bad mornings.");
  // Responders, the executive and the managers, as the desk lists them.
  assert.deepEqual([...world.members.get(room.id)!].sort(), ["UAPPROVE", "ULEAD", "ULEGAL", "UOWNER", "UREVIEW", "USTEVE"]);
  assert.equal(room.topic, "🔴 Live since 14:02 UTC");
  assert.match(text(steve.responses.at(-1)!.body), new RegExp(`War room open: <#${room.id}>`));

  const posted = steve.calls.filter(({ method, body }) => method === "chat.postMessage" && body.channel === room.id);
  assert.match(text(posted[0].body), new RegExp(WARROOM_ACTIONS.standDown.replace(/\./g, "\\.")));
  // The crisis card goes in as a room card: no Approve, decided in a DM.
  assert.match(text(posted[1].body), /Cedarline leaked customer emails/);
  assert.doesNotMatch(text(posted[1].body), /steve\.card\.decide/);
  assert.deepEqual((await readTrail("c-102")).places.map(({ channel }) => channel), [room.id]);

  const canvas = world.canvases.get(room.canvas!)!.markdown;
  // The tab's title names the war room; Steve adds no heading of his own.
  assert.equal(room.tabs![0].label, `War room · ${fixture.groups.find(entry => entry.id === fixture.warrooms[0].group)!.label}`);
  assert.doesNotMatch(canvas, /^# /m);
  assert.match(canvas, /## Roles\n\n- \[ \] Incident lead: Dana Okafor\n/);
  // Roles are plain names: the canvas is rewritten on every refresh, and a mention would ping them each time.
  assert.doesNotMatch(canvas, /!\[\]\(@|<@/);
  assert.match(canvas, /- \[ \] Executive: Sam Reyes\n/);
  assert.match(canvas, /## Timeline\n\n- 14:02 UTC \(\+00:00\) · War room opened/);

  // Asking again finds the same room.
  await steve.command("warroom cedarline", { user: "UOWNER" });
  assert.match(text(steve.responses.at(-1)!.body), /already open/);
  assert.equal(steve.calls.filter(({ method }) => method === "conversations.create").length, 1);
});

test("a crisis the desk flags opens the war room by itself; activity fills the timeline and the clock runs", async t => {
  const { steve, world, canvas } = await setUp(t);
  assert.deepEqual(await syncWarRooms(botRequest, new Date(now)), ["opened"]);
  assert.ok(world.byName(name));

  t.mock.timers.setTime(now + 42 * 60_000);
  const escalated = await steve.deskWrite("/v1/cards/c-102/actions", reviewer, { version: "1", action: "escalate", reason_id: "r-legal" });
  assert.equal(escalated.status, 200);
  assert.deepEqual(await syncWarRooms(botRequest, new Date(now + 42 * 60_000)), ["refreshed"]);
  // Decision 99: Slack keeps the topic with shortcodes; Steve still sees it as the same topic.
  world.byName(name)!.topic = ":red_circle: Live since 14:02 UTC";
  assert.deepEqual(await syncWarRooms(botRequest, new Date(now + 50 * 60_000)), ["refreshed"]);
  // Decision 98: the topic was set once, on open; the running clock is in the canvas only.
  assert.equal(topicText(world.byName(name)!.topic), "🔴 Live since 14:02 UTC");
  assert.equal(steve.calls.filter(({ method }) => method === "conversations.setTopic").length, 1, "no topic line while the room is live");
  assert.match(canvas(), /🔴 Live · 00:50 in/);
  assert.match(canvas(), /- 14:02 UTC \(\+00:00\) · Mara Quill escalated/);
  // The reviewer acted, so their role is ticked.
  assert.match(canvas(), /- \[x\] Responder: Mara Quill · acted 14:02 UTC/);
  assert.equal(steve.calls.filter(({ method }) => method === "conversations.create").length, 1);
});

test("Stand down is for managers: it writes the review, archives the channel, and the room stays down today", async t => {
  const { steve, world, canvas } = await setUp(t);
  await syncWarRooms(botRequest, new Date(now));
  const room = world.byName(name)!;
  await steve.deskWrite("/v1/cards/c-102/actions", reviewer, { version: "1", action: "escalate", reason_id: "r-legal" });
  const click = (userId: string) => steve.deliver(signSlackAction(signingSecret, {
    actionId: WARROOM_ACTIONS.standDown, value: "wr-cedarline", userId, channelId: room.id,
    responseUrl: "https://hooks.slack.com/actions/TTEST/1/wr",
  }));

  await click("UREVIEW");
  assert.match(text(steve.responses.at(-1)!.body), /Only a manager the desk names can stand the war room down/);
  assert.equal(room.archived, false);

  t.mock.timers.setTime(now + 90 * 60_000);
  const intro = steve.calls.find(({ method, body }) => method === "chat.postMessage" && body.channel === room.id)!;
  assert.match(text(intro.body), new RegExp(WARROOM_ACTIONS.standDown.replace(/\./g, "\\.")));
  const beforeStandDown = steve.calls.length;
  await click("ULEAD");
  assert.equal(room.archived, true);
  // The intro message is redrawn without its Stand down button, before the channel is archived.
  const after = steve.calls.slice(beforeStandDown);
  const redraw = after.findIndex(({ method, body }) => method === "chat.update" && body.channel === room.id && body.ts === "1796220120.000001");
  assert.ok(redraw >= 0, "the clicked intro message is redrawn");
  assert.doesNotMatch(text(after[redraw].body), new RegExp(WARROOM_ACTIONS.standDown.replace(/\./g, "\\.")));
  assert.match(text(after[redraw].body), /Stood down/);
  assert.ok(redraw < after.findIndex(({ method }) => method === "conversations.archive"));
  assert.equal(room.topic, "✅ Stood down · 01:30");
  const review = canvas();
  // The heading names the group as the desk labels it.
  const group = fixture.groups.find(entry => entry.id === fixture.warrooms[0].group)!.label;
  assert.ok(review.startsWith(`# ✅ Incident review · ${group}\n`));
  assert.match(review, /Stood down\*\* at 15:32 UTC by !\[\]\(@ULEAD\), after 01:30/);
  assert.match(review, /Time to first response: 00:00 \(Mara Quill\)/);
  assert.match(review, /## Who acted\n\n- Mara Quill: 1 action/);
  // The review takes over the war room's own canvas tab; no second tab.
  assert.equal(room.tabs!.length, 1);

  // Decision 97: the executive's Home tab no longer calls the stood-down room open.
  await steve.event({ type: "app_home_opened", user: "UOWNER", channel: "DUOWNER", tab: "home" });
  const home = text(steve.calls.filter(({ method }) => method === "views.publish").at(-1)!.body.view);
  assert.ok(home.includes(`🟠 *${group}*: crisis, war room stood down today`), home);
  assert.doesNotMatch(home, /war room open/);

  // The desk still flags the crisis, but a room stood down today stays down.
  assert.deepEqual(await syncWarRooms(botRequest, new Date(now + 91 * 60_000)), []);
  assert.equal(steve.calls.filter(({ method }) => method === "conversations.create").length, 1);
});

test("names, clocks and picking a war room", () => {
  assert.equal(warRoomName("Cedarline", new Date(now)), name);
  assert.equal(warRoomName("a b/c", new Date(now)), "warroom-a-b-c-20261202");
  assert.equal(elapsed(42), "00:42");
  assert.equal(elapsed(125), "02:05");
  assert.equal(liveClock(now, new Date(now + 42 * 60_000)), "🔴 Live · 00:42 in");
  assert.equal(liveTopic(now), "🔴 Live since 14:02 UTC", "the same at any later time; the channel's name carries the day");
  // Decision 99: Slack answers a topic with its emoji as shortcodes.
  assert.equal(topicText(":red_circle: Live since 14:02 UTC"), "🔴 Live since 14:02 UTC");
  assert.equal(topicText(":white_check_mark: Stood down · 01:30"), "✅ Stood down · 01:30");
  const room = (id: string, crisis: boolean): WarRoom => ({ id, group: id.toUpperCase(), slug: id, crisis, card_ids: [], responders: [], execs: [], managers: [] });
  const rooms = [room("one", false), room("two", true)];
  assert.equal(pickWarRoom(rooms, "TWO")?.id, "two");
  assert.equal(pickWarRoom(rooms, "")?.id, "two", "the only crisis");
  assert.equal(pickWarRoom([room("one", false), room("two", false)], ""), undefined);
  assert.equal(pickWarRoom(rooms, "three"), undefined);
});
