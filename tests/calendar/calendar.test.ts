/**
 * Decision 93: the desk's schedule as a Slack List per space. Expected results
 * come from the decision, the contract and the fixture's schedule: one list per
 * space named from the desk's title and the space's label, shared with the
 * space's rooms and bookmarked in Steve's HQ; rows follow the desk; Approve and
 * Reschedule go to the desk, which decides.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CALENDAR_ACTIONS, CALENDAR_FORM, listName, syncCalendars, type ListResult } from "../../agent/lib/calendar.ts";
import { botRequest } from "../../agent/lib/card-follow.ts";
import { memoryTrailStore, setTrailStore } from "../../agent/lib/card-trail.ts";
import { CONNECT_FORM } from "../../agent/lib/connect.ts";
import type { Schedule, ScheduledItem } from "../../agent/lib/desk-types.ts";
import { HUB_NAME } from "../../agent/lib/hub.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { createDesk, type Fixture } from "../../standin/desk.ts";
import { assertResponse } from "../standin/schema.ts";
import { signingSecret, startSteve } from "../support/harness.ts";
import { signSlackAction } from "../support/sign-slack.ts";
import { slackWorld } from "../support/slack-world.ts";

const lead = "slack:TTEST:ULEAD";
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const now = Date.parse("2026-12-02T14:02:00Z");
const text = (value: unknown) => JSON.stringify(value);
const title = (fixture as unknown as { schedule: { title: string } }).schedule.title;
const responseUrl = "https://hooks.slack.com/actions/TTEST/1/calendar";
const write = (read: boolean) => read ? "GET" : "POST";
const blocksOf = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value) as { type: string; elements?: { action_id: string; value: string }[] }[];

async function setUp(t: TestContext, { lists = true } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now });
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const world = slackWorld({ created: now / 1000, lists });
  const steve = await startSteve(t, {
    actors: { [lead]: "p-lead", [reviewer]: "p-reviewer", [approver]: "p-approver", "slack:TTEST:UOWNER": "p-owner", "slack:TTEST:ULEGAL": "p-legal" },
    reply: world.reply, now, env: { SLACK_APP_ID: "A0STEVE" },
  });
  return { steve, world };
}

/** `/steve connect` with every space, as the room lead. */
async function connectAll(steve: Awaited<ReturnType<typeof setUp>>["steve"]) {
  await steve.command("connect", { user: "ULEAD" });
  const view = JSON.parse(String(steve.calls.find(({ method }) => method === "views.open")!.body.view));
  await steve.interact({
    type: "view_submission", user: { id: "ULEAD", team_id: "TTEST" }, team: { id: "TTEST" },
    view: { id: "V0CONNECT", callback_id: CONNECT_FORM.callbackId, private_metadata: view.private_metadata, state: { values: {
      [CONNECT_FORM.blockId]: { [CONNECT_FORM.actionId]: { type: "checkboxes", selected_options: [{ value: "s-cedarline" }, { value: "s-harbor" }] } },
    } } },
  });
}

test("the desk shows its schedule and decides who may approve or move an item", async t => {
  const { steve } = await setUp(t);
  const schedule = await steve.deskRead("/v1/schedule", lead) as Schedule;
  assertResponse("GET", "/v1/schedule", 200, schedule);
  assert.equal(schedule.title, title);
  assert.deepEqual(schedule.items.map(item => [item.id, item.status]),
    [["sch-trail", "waiting"], ["sch-linen", "waiting"], ["sch-care", "approved"], ["sch-hiring", "waiting"], ["sch-letter", "approved"]]);
  assert.equal(schedule.items[0].owner, reviewer);

  const act = (actor: string, id: string, body: unknown) => steve.deskWrite(`/v1/schedule/${id}/actions`, actor, body);
  const refused = await act(approver, "sch-trail", { action: "approve", version: "1" });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, "refused");
  const approved = await act(reviewer, "sch-trail", { action: "approve", version: "1" });
  const item = await approved.json() as ScheduledItem;
  assertResponse(write(false), "/v1/schedule/{itemId}/actions", 200, item);
  assert.deepEqual([item.status, item.version], ["approved", "2"]);
  assert.equal((await act(reviewer, "sch-trail", { action: "approve", version: "1" })).status, 409, "an old version is stale");
  assert.equal((await act(reviewer, "sch-linen", { action: "reschedule", version: "1", at: "2026-12-01T09:00:00Z" })).status, 422, "not in the past");
  const moved = await (await act(reviewer, "sch-linen", { action: "reschedule", version: "1", at: "2026-12-04T09:30:00Z" })).json() as ScheduledItem;
  assert.deepEqual([moved.at, moved.version], ["2026-12-04T09:30:00.000Z", "2"]);
});

// Decision 95: a long-running stand-in keeps a calendar that looks ahead, not one stuck on its first day.
test("days after the stand-in started, a waiting item rolls forward to its next day; an approved one that went out is done", () => {
  let clock = now;
  const desk = createDesk(fixture as Fixture, () => clock);
  const first = desk.listSchedule({});
  clock = now + 3 * 24 * 60 * 60_000 + 60_000;
  const later = desk.listSchedule({});
  for (const item of later.items) {
    const before = first.items.find(entry => entry.id === item.id)!;
    if (before.status === "waiting") {
      assert.ok(Date.parse(item.at) > clock, `${item.id} is still ahead`);
      assert.ok(Date.parse(item.at) - clock <= 24 * 60 * 60_000, `${item.id} within a day of now`);
      assert.equal(new Date(item.at).toISOString().slice(11), new Date(before.at).toISOString().slice(11), "same time of day");
      assert.equal(item.version, before.version, "rolling is not an edit");
    }
  }
  assert.ok(later.items.some(item => item.status === "done"), "what was approved and went out is done");
});

test("before Steve's HQ exists there is nowhere to keep the lists", async t => {
  await setUp(t);
  assert.equal(await syncCalendars(botRequest), "no_hub");
});

test("connecting makes one list per space, shared with its rooms and bookmarked in the HQ", async t => {
  const { steve, world } = await setUp(t);
  await connectAll(steve);
  const hub = world.byName(HUB_NAME)!;
  const lists = [...world.lists.entries()];
  assert.deepEqual(lists.map(([, list]) => list.name), [listName(title, "Cedarline"), listName(title, "Harbor & Pine")]);
  const [[cedarId, cedar], [harborId, harbor]] = lists;
  assert.deepEqual(cedar.schema.map(column => column.name), ["Item", "Where", "Day", "Time", "Status", "Owner", "Desk id"]);
  // The space's rooms may read it, and so may the HQ, where its bookmark is (decision 95).
  assert.deepEqual(Object.keys(cedar.access).sort(), [world.byName("steve-customer-care")!.id, world.byName("steve-voice-and-social")!.id, hub.id].sort());
  assert.deepEqual(Object.values(cedar.access), ["read", "read", "read"]);
  assert.ok(Object.keys(harbor.access).includes(hub.id), "every list opens from the HQ bookmark");
  // Bookmarked in the HQ, which is how Steve finds it again.
  assert.deepEqual(world.bookmarks.get(hub.id)!.filter(mark => mark.title.startsWith(title)).map(mark => [mark.title, mark.link]), [
    [listName(title, "Cedarline"), `https://app.slack.com/lists/TTEST/${cedarId}`],
    [listName(title, "Harbor & Pine"), `https://app.slack.com/lists/TTEST/${harborId}`],
  ]);
  const rows = world.rows(cedarId);
  assert.deepEqual(rows.map(row => row.desk_id), ["sch-trail", "sch-care", "sch-hiring"]);
  assert.deepEqual(rows[0], {
    item: "Trail season kickoff: carousel of five routes", where: "Instagram", day: "2026-12-02", time: "17:02 UTC",
    status: "waiting", owner: "UREVIEW", desk_id: "sch-trail",
  });
  // The progress message names the lists.
  const last = text(steve.calls.filter(({ method, body }) => method === "chat.update" && body.channel === "DULEAD").at(-1)!.body);
  assert.match(last, /Shared calendars · Content calendar · Cedarline, Content calendar · Harbor &amp; Pine/);
});

test("a later sync adds nothing twice and changes only what the desk changed", async t => {
  const { steve, world } = await setUp(t);
  await connectAll(steve);
  const outcomes = (results: Awaited<ReturnType<typeof syncCalendars>>) => (results as ListResult[]).map(({ outcome, added, changed }) => [outcome, added, changed]);
  assert.deepEqual(outcomes(await syncCalendars(botRequest)), [["current", 0, 0], ["current", 0, 0]]);
  await steve.deskWrite("/v1/schedule/sch-trail/actions", reviewer, { action: "approve", version: "1" });
  assert.deepEqual(outcomes(await syncCalendars(botRequest)), [["updated", 0, 1], ["current", 0, 0]]);
  const [cedarId] = world.lists.keys();
  assert.equal(world.rows(cedarId)[0].status, "approved");
  assert.equal(world.rows(cedarId).length, 3);
});

// Decision 97: seen live, a list made before decision 95 still opened as "no access" from the HQ bookmark.
test("a list made before the HQ was shared gets the HQ's read access on the next sync", async t => {
  const { steve, world } = await setUp(t);
  await connectAll(steve);
  const hub = world.byName(HUB_NAME)!;
  const [[, cedar]] = [...world.lists.entries()];
  delete cedar.access[hub.id];
  await syncCalendars(botRequest);
  assert.equal(cedar.access[hub.id], "read");
  assert.equal(Object.values(cedar.access).filter(level => level !== "read").length, 0, "read only");
});

test("on a free workspace Steve skips the lists without an error", async t => {
  const { steve, world } = await setUp(t, { lists: false });
  await connectAll(steve);
  assert.equal(world.lists.size, 0);
  assert.deepEqual((await syncCalendars(botRequest) as ListResult[]).map(({ outcome }) => outcome), ["unavailable"]);
  const last = text(steve.calls.filter(({ method, body }) => method === "chat.update" && body.channel === "DULEAD").at(-1)!.body);
  assert.match(last, /Slack Lists need a paid plan/);
});

test("/steve calendar sends the next days to the DM; Approve goes to the desk, which decides", async t => {
  const { steve, world } = await setUp(t);
  await connectAll(steve);
  await steve.command("calendar", { user: "UREVIEW" });
  assert.match(text(steve.responses.at(-1)!.body), /is in your DM/);
  const dm = steve.calls.filter(({ method, body }) => method === "chat.postMessage" && body.channel === "DUREVIEW").at(-1)!;
  const blocks = blocksOf(dm.body.blocks);
  const buttons = blocks.flatMap(block => block.elements ?? []).filter(element => element.action_id);
  // Approve only where an item waits; Reschedule on each one in the next 7 days.
  assert.equal(buttons.filter(button => button.action_id === CALENDAR_ACTIONS.approve).length, 3);
  assert.equal(buttons.filter(button => button.action_id === CALENDAR_ACTIONS.reschedule).length, 5);
  const approve = buttons.find(button => button.action_id === CALENDAR_ACTIONS.approve && JSON.parse(button.value).id === "sch-trail")!;

  // Someone else's item: the desk refuses, in its own words.
  await steve.deliver(signSlackAction(signingSecret, { actionId: CALENDAR_ACTIONS.approve, value: approve.value, userId: "UAPPROVE", channelId: "DUAPPROVE", responseUrl }));
  assert.match(text(steve.responses.at(-1)!.body), /Only its owner or a manager/);

  await steve.deliver(signSlackAction(signingSecret, { actionId: CALENDAR_ACTIONS.approve, value: approve.value, userId: "UREVIEW", channelId: "DUREVIEW", responseUrl }));
  assert.match(text(steve.responses.at(-1)!.body), /✅ \*Trail season kickoff: carousel of five routes\* is approved for 2026-12-02 17:02 UTC/);
  const [cedarId] = world.lists.keys();
  assert.equal(world.rows(cedarId)[0].status, "approved", "the list follows at once");
});

test("Reschedule opens a date and time form; the desk moves the item and the list follows", async t => {
  const { steve, world } = await setUp(t);
  await connectAll(steve);
  await steve.command("calendar", { user: "ULEAD" });
  const dm = steve.calls.filter(({ method, body }) => method === "chat.postMessage" && body.channel === "DULEAD").at(-1)!;
  const value = blocksOf(dm.body.blocks)
    .flatMap(block => block.elements ?? []).find(element => element.action_id === CALENDAR_ACTIONS.reschedule && JSON.parse(element.value).id === "sch-hiring")!.value;
  await steve.deliver(signSlackAction(signingSecret, { actionId: CALENDAR_ACTIONS.reschedule, value, userId: "ULEAD", channelId: "DULEAD", triggerId: "4.5.6", responseUrl }));
  const opened = steve.calls.filter(({ method }) => method === "views.open").at(-1)!;
  assert.equal(opened.body.trigger_id, "4.5.6");
  const view = JSON.parse(String(opened.body.view));
  assert.equal(view.callback_id, CALENDAR_FORM.callbackId);

  const submit = (date: string, time: string) => steve.interact({
    type: "view_submission", user: { id: "ULEAD", team_id: "TTEST" }, team: { id: "TTEST" },
    view: { id: "V0MOVE", callback_id: CALENDAR_FORM.callbackId, private_metadata: view.private_metadata, state: { values: {
      [CALENDAR_FORM.dayBlock]: { [CALENDAR_FORM.dayAction]: { type: "datepicker", selected_date: date } },
      [CALENDAR_FORM.timeBlock]: { [CALENDAR_FORM.timeAction]: { type: "timepicker", selected_time: time } },
    } } },
  });
  const past = await submit("2026-12-01", "09:00");
  assert.equal(past.body?.response_action, "errors");
  assert.match(text(past.body), /Pick a time in the future/);
  const moved = await submit("2026-12-05", "16:45");
  assert.equal(moved.status, 200);
  assert.notEqual(moved.body?.response_action, "errors");
  const item = (await steve.deskRead("/v1/schedule", lead) as Schedule).items.find(entry => entry.id === "sch-hiring")!;
  assert.equal(item.at, "2026-12-05T16:45:00.000Z");
  const [cedarId] = world.lists.keys();
  const row = world.rows(cedarId).find(entry => entry.desk_id === "sch-hiring")!;
  assert.deepEqual([row.day, row.time], ["2026-12-05", "16:45 UTC"]);
});
