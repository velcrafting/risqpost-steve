/**
 * Decision 85: each room's command center. Expected results come from the
 * decision, the fixture and the room rule (decision 80), not from the code.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { botRequest } from "../../agent/lib/card-follow.ts";
import { memoryTrailStore, setTrailStore } from "../../agent/lib/card-trail.ts";
import type { Card } from "../../agent/lib/desk-types.ts";
import { drawCommandCenter, dueDot, INBOX_ZERO, refreshCommandCenters, roomStatus } from "../../agent/lib/command-center.ts";
import { redrawRoomsSoon, ROOM_ACTIONS, syncRooms } from "../../agent/lib/rooms.ts";
import { CARD_ACTIONS } from "../../agent/lib/card-actions.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { signingSecret, startSteve } from "../support/harness.ts";
import { signSlackAction } from "../support/sign-slack.ts";
import { slackWorld } from "../support/slack-world.ts";

const lead = "slack:TTEST:ULEAD";
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const legal = "slack:TTEST:ULEGAL";
const now = Date.parse("2026-12-02T14:02:00Z");

async function setUp(t: TestContext) {
  // The set-up click reads the clock: hold it at the stand-in's start.
  t.mock.timers.enable({ apis: ["Date"], now });
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const world = slackWorld();
  const steve = await startSteve(t, {
    actors: { [lead]: "p-lead", [reviewer]: "p-reviewer", [approver]: "p-approver", [legal]: "p-legal" },
    reply: world.reply, now,
  });
  await steve.deliver(signSlackAction(signingSecret, {
    actionId: ROOM_ACTIONS.setup, value: "setup", userId: "ULEAD", responseUrl: "https://hooks.slack.com/actions/TTEST/1/cc",
  }));
  const canvasOf = (name: string) => world.canvases.get(world.byName(name)!.canvas!)!.markdown;
  return { steve, world, canvasOf };
}

test("setting rooms up gives each room a command center with status, waiting cards and the footer", async t => {
  const { steve, world, canvasOf } = await setUp(t);
  for (const name of ["steve-customer-care", "steve-voice-and-social", "steve-escalations", "steve-report"]) {
    assert.ok(world.byName(name)!.canvas, `${name} has a channel canvas`);
    assert.match(canvasOf(name), /Filed by Steve\. Blessed by St\. Eve\./);
    // The tab's title already names the room; Steve adds no heading of his own.
    assert.equal(world.byName(name)!.tabs![0].label, `Command center · #${name}`);
    assert.doesNotMatch(canvasOf(name), /^# /m);
  }
  assert.equal(steve.calls.filter(({ method }) => method === "conversations.canvases.create").length, 4);
  assert.match(JSON.stringify(steve.responses.at(-1)!.body), /command center made/);
  // Slack keeps canvases as tabs and allows several: a second refresh finds
  // Steve's tab by its label and rewrites it instead of adding another.
  await refreshCommandCenters(botRequest, new Date(now));
  assert.equal(steve.calls.filter(({ method }) => method === "conversations.canvases.create").length, 4);
  for (const name of ["steve-customer-care", "steve-report"]) assert.equal(world.byName(name)!.tabs!.length, 1, name);

  const care = canvasOf("steve-customer-care");
  // Two normal cards, none overdue: calm. The owner is mentioned by Slack id, from the desk's waiting_on.
  assert.match(care, /🟢 Calm\.\*\* 2 waiting · 0 urgent/);
  // Owners are plain names: Steve rewrites the canvas on each refresh, and a mention would ping them every time.
  assert.doesNotMatch(care, /!\[\]\(@|<@/);
  assert.match(care, /\| A customer asks when the delayed order ships \| Mara Quill \| 🟢 \d\d:\d\d UTC \(in 40m\) \| \[Open\]\(https:\/\/slack\.invalid\/archives\/G\d+\/p\d+\) \|/);
  assert.match(care, /⏸️/, "the held card shows it is on hold");
  assert.match(care, /## Today's escalations\n\nNo escalations today\./);

  // The urgent card makes the escalations room hot.
  assert.match(canvasOf("steve-escalations"), /🔴 Hot\.\*\* 1 waiting · 1 urgent/);
  // The report room carries the desk's numbers.
  assert.match(canvasOf("steve-report"), /\| Waiting \| Urgent \| Second approval \| On hold \| Done \|/);
});

test("a card not everyone in the room may see is a locked row with nothing from the card", async t => {
  const { canvasOf } = await setUp(t);
  const voice = canvasOf("steve-voice-and-social");
  assert.equal((voice.match(/🔒 A card not everyone here may see/g) ?? []).length, 1);
  assert.match(voice, /1 locked/);
  // c-301 belongs to a group only its owner may see: nothing of it reaches the room's canvas.
  const hidden = fixture.cards.find(card => card.id === "c-301")!;
  for (const value of [hidden.title, hidden.item.text, hidden.why]) assert.equal(voice.includes(value), false, value);
});

test("a change rewrites the canvas: the escalation joins today's checklist and the 24-hour feed", async t => {
  const { steve, canvasOf } = await setUp(t);
  const response = await steve.deskWrite("/v1/cards/c-102/actions", reviewer, { version: "1", action: "escalate", reason_id: "r-legal" });
  assert.equal(response.status, 200);
  const edits = steve.calls.length;
  await syncRooms(botRequest, { cardId: "c-102", now: new Date(now) });
  assert.ok(steve.calls.slice(edits).some(({ method }) => method === "canvases.edit"), "the canvas is rewritten, not made again");
  const escalations = canvasOf("steve-escalations");
  assert.match(escalations, /- \[ \] \*\*[^*]+\*\* → Priya Nair · Mara Quill escalated/);
  assert.match(escalations, /## Last 24h\n\n- 14:02 UTC · \*\*/);
});

// Decision 98: seen live, a desk that sends no change event left the canvas to the 15-minute pulse.
test("a decision clicked in Steve redraws the room's canvas at once, with no change event from the desk", async t => {
  const { steve, canvasOf } = await setUp(t);
  assert.doesNotMatch(canvasOf("steve-escalations"), /## Last 24h\n\n- 14:02/);
  const before = steve.calls.length;
  await steve.deliver(signSlackAction(signingSecret, {
    actionId: CARD_ACTIONS.decide, value: JSON.stringify({ cardId: "c-102", version: "1", choiceId: "a" }), userId: "UREVIEW", channelId: "DUREVIEW",
  }));
  const after = steve.calls.slice(before);
  assert.ok(after.some(({ method }) => method === "canvases.edit"), "the command center is rewritten");
  assert.match(canvasOf("steve-escalations"), /## Last 24h\n\n- 14:02 UTC · \*\*[^*]+\*\* · Mara Quill/);
});

test("a burst of changes shares one redraw", async t => {
  const { steve } = await setUp(t);
  process.env.STEVE_REDRAW_DELAY_MS = "20";
  const edits = () => steve.calls.filter(({ method }) => method === "canvases.edit").length;
  const start = edits();
  await redrawRoomsSoon(botRequest);
  const one = edits() - start;
  assert.ok(one > 0);
  const first = redrawRoomsSoon(botRequest);
  assert.equal(redrawRoomsSoon(botRequest), first, "a second change joins the queued redraw");
  await first;
  assert.equal(edits() - start, 2 * one, "two changes in a burst draw once");
});

test("drawn from nothing: an empty room says inbox zero, and the status follows urgency and load", () => {
  const at = new Date(now);
  const markdown = drawCommandCenter(
    { name: "steve-room", purpose: "A room.", kind: "topic" },
    { rows: [], feed: [], titles: new Map(), finished: new Set() }, "TTEST", at,
  );
  assert.ok(markdown.includes(INBOX_ZERO));
  assert.equal(INBOX_ZERO, "Inbox zero. St. Eve weeps.");
  assert.equal(roomStatus([], at), "calm");
  const due = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  assert.equal(roomStatus([{ priority: "normal", due_at: due(30) }, { priority: "normal", due_at: due(30) }], at), "calm");
  assert.equal(roomStatus([1, 2, 3].map(() => ({ priority: "normal" as const, due_at: due(30) })), at), "busy");
  assert.equal(roomStatus([{ priority: "normal", due_at: due(-1) }], at), "hot");
  assert.equal(roomStatus([{ priority: "urgent", due_at: null }], at), "hot");
});

test("typed text from the desk is escaped in the canvas", () => {
  const markdown = drawCommandCenter(
    { name: "steve-room", purpose: "# not a heading | pipe", kind: "topic" },
    { rows: [], feed: [], titles: new Map(), finished: new Set() }, "TTEST", new Date(now),
  );
  assert.match(markdown, /_\\# not a heading \\\| pipe_/);
});

// Decision 98: a due time on another day carries its day, as the brief's does (decision 96).
test("a due time on another day says the day, in the summary and the table", () => {
  const at = new Date(now); // 2 Dec 14:02 UTC
  const card = (id: string, due_at: string) => ({ id, title: id, priority: "normal", due_at, waiting_on: null, held_reason: null }) as unknown as Card;
  const rows = [card("Old", "2026-11-30T03:28:00Z"), card("Later today", "2026-12-02T18:00:00Z")].map(seen => ({ seen, card: seen, link: undefined }));
  const markdown = drawCommandCenter({ name: "steve-room", purpose: "", kind: "topic" },
    { rows, feed: [], titles: new Map(), finished: new Set() } as never, "TTEST", at);
  assert.match(markdown, /next due 30 Nov 03:28 UTC \(58h 34m overdue\)/);
  assert.match(markdown, /\| Old \| — \| 🔴 30 Nov 03:28 UTC \(58h 34m overdue\) \|/);
  assert.match(markdown, /\| Later today \| — \| 🟢 18:00 UTC \(in 3h 58m\) \|/, "today's time stays short");
});

// Decision 101: each waiting row's due time carries a dot a viewer reads at a glance.
test("a due time's dot: red when overdue, orange within half an hour, green otherwise", () => {
  const at = new Date(now);
  const due = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  assert.equal(dueDot(due(-1), at), "🔴");
  assert.equal(dueDot(due(10), at), "🟠");
  assert.equal(dueDot(due(30), at), "🟠");
  assert.equal(dueDot(due(31), at), "🟢");
});
