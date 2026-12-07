/**
 * Decision 90: `/steve connect`, one-step setup. Expected results come from the
 * decision, the contract and the fixture: the desk names its spaces and decides
 * who may connect them; Steve sets up the rooms of the connected spaces (and the
 * rooms with no space), their command centers, the HQ and its bookmarks, with
 * one progress message that updates as each piece lands.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { memoryTrailStore, setTrailStore } from "../../agent/lib/card-trail.ts";
import { CONNECT_FORM } from "../../agent/lib/connect.ts";
import { HUB_NAME } from "../../agent/lib/hub.ts";
import type { SpaceList } from "../../agent/lib/desk-types.ts";
import { startSteve } from "../support/harness.ts";
import { slackWorld } from "../support/slack-world.ts";
import { assertResponse } from "../standin/schema.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };

const lead = "slack:TTEST:ULEAD";
const reviewer = "slack:TTEST:UREVIEW";
const now = Date.parse("2026-12-02T14:02:00Z");
const text = (value: unknown) => JSON.stringify(value);
// The desk's own word for a space comes from the fixture; the core knows none.
const word = (fixture as { space_word: string }).space_word;
const verb = (read: boolean) => read ? "GET" : "POST";

async function setUp(t: TestContext, env: Record<string, string> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now });
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const world = slackWorld();
  const steve = await startSteve(t, {
    actors: { [lead]: "p-lead", [reviewer]: "p-reviewer", "slack:TTEST:UAPPROVE": "p-approver", "slack:TTEST:UOWNER": "p-owner", "slack:TTEST:ULEGAL": "p-legal" },
    reply: world.reply, now, env: { SLACK_APP_ID: "A0STEVE", ...env },
  });
  return { steve, world };
}

function submission(view: Record<string, unknown>, user: string, picked: string[]) {
  return {
    type: "view_submission",
    user: { id: user, team_id: "TTEST" },
    team: { id: "TTEST" },
    view: {
      id: "V0CONNECT",
      callback_id: CONNECT_FORM.callbackId,
      private_metadata: view.private_metadata,
      state: { values: { [CONNECT_FORM.blockId]: { [CONNECT_FORM.actionId]: {
        type: "checkboxes", selected_options: picked.map(value => ({ value })),
      } } } },
    },
  };
}

test("the desk lists its spaces and decides who may connect them", async t => {
  const { steve } = await setUp(t);
  const list = await steve.deskRead("/v1/spaces", lead) as SpaceList;
  assertResponse("GET", "/v1/spaces", 200, list);
  assert.equal(list.word, word);
  assert.deepEqual(list.spaces.map(space => [space.label, space.connected]), [["Cedarline", false], ["Harbor & Pine", false]]);

  const refused = await steve.deskWrite("/v1/spaces/connections", reviewer, { space_ids: ["s-harbor"] });
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).code, "refused");
  const unknown = await steve.deskWrite("/v1/spaces/connections", lead, { space_ids: ["s-nowhere"] });
  assert.equal(unknown.status, 422);
  const connected = await steve.deskWrite("/v1/spaces/connections", lead, { space_ids: ["s-harbor"] });
  const body = await connected.json() as SpaceList;
  assertResponse(verb(false), "/v1/spaces/connections", 200, body);
  assert.deepEqual(body.spaces.filter(space => space.connected).map(space => space.id), ["s-harbor"]);
});

test("someone the desk doesn't know gets the link step first", async t => {
  const { steve } = await setUp(t, { DESK_LINK_URL: "https://desk.invalid/link" });
  await steve.command("connect", { user: "USTRANGER" });
  const reply = text(steve.responses.at(-1)!.body);
  assert.match(reply, /https:\/\/desk\.invalid\/link/);
  assert.match(reply, /\/steve connect/);
  assert.equal(steve.calls.filter(({ method }) => method === "views.open").length, 0);
});

test("/steve connect opens a picker with the desk's spaces in the desk's word", async t => {
  const { steve } = await setUp(t);
  await steve.command("connect", { user: "ULEAD" });
  const opened = steve.calls.find(({ method }) => method === "views.open")!;
  assert.equal(opened.body.trigger_id, "1.2.3");
  const view = JSON.parse(String(opened.body.view));
  assert.equal(view.callback_id, CONNECT_FORM.callbackId);
  assert.match(text(view), /Cedarline/);
  assert.match(text(view), /Harbor & Pine/);
  assert.match(text(view), new RegExp(`${word}s`));
  assert.match(text(steve.responses.at(-1)!.body), new RegExp(`Pick the ${word}s`));
});

test("connecting builds the rooms, command centers, HQ and bookmarks in one go, with a progress message", async t => {
  const { steve, world } = await setUp(t);
  await steve.command("connect", { user: "ULEAD" });
  const view = JSON.parse(String(steve.calls.find(({ method }) => method === "views.open")!.body.view));
  const answer = await steve.interact(submission(view, "ULEAD", ["s-harbor"]));
  assert.equal(answer.status, 200);

  // Harbor & Pine has no rooms of its own: only the rooms with no space are set up.
  assert.equal(world.byName("steve-customer-care"), undefined);
  assert.equal(world.byName("steve-voice-and-social"), undefined);
  const escalations = world.byName("steve-escalations")!;
  assert.ok(escalations.canvas, "the escalations room has its command center");
  assert.ok(world.byName("steve-report")!.canvas);
  const hub = world.byName(HUB_NAME)!;
  assert.ok(hub, "the HQ is made");
  assert.deepEqual(world.bookmarks.get(escalations.id)!.map(mark => mark.title).at(-1), "Steve HQ");

  // One progress message in the person's DM, updated as each piece lands, ending with St. Eve.
  const posted = steve.calls.filter(({ method, body }) => method === "chat.postMessage" && body.channel === "DULEAD");
  assert.equal(posted.length, 1);
  const updates = steve.calls.filter(({ method, body }) => method === "chat.update" && body.channel === "DULEAD");
  assert.ok(updates.length >= 3, "the progress message updates step by step");
  const last = text(updates.at(-1)!.body);
  assert.match(last, /Harbor &amp; Pine/, "typed text is escaped for Slack");
  assert.match(last, /St\. Eve/);
  assert.doesNotMatch(last, /⏳/);
  assert.match(last, new RegExp(`<#${hub.id}>`));

  // The desk recorded the connection.
  const list = await steve.deskRead("/v1/spaces", lead) as SpaceList;
  assert.deepEqual(list.spaces.filter(space => space.connected).map(space => space.id), ["s-harbor"]);
});

test("connecting a space sets up its own rooms too", async t => {
  const { steve, world } = await setUp(t);
  await steve.command("connect", { user: "ULEAD" });
  const view = JSON.parse(String(steve.calls.find(({ method }) => method === "views.open")!.body.view));
  await steve.interact(submission(view, "ULEAD", ["s-cedarline"]));
  assert.ok(world.byName("steve-customer-care")!.canvas);
  assert.ok(world.byName("steve-voice-and-social"));
});

test("the desk's refusal stays in the form, in its own words, and nothing is built", async t => {
  const { steve, world } = await setUp(t);
  await steve.command("connect", { user: "UREVIEW" });
  const view = JSON.parse(String(steve.calls.find(({ method }) => method === "views.open")!.body.view));
  const answer = await steve.interact(submission(view, "UREVIEW", ["s-harbor"]));
  assert.equal(answer.body?.response_action, "errors");
  assert.match(text(answer.body), /Only a room manager/);
  assert.equal(world.byName(HUB_NAME), undefined);

  const empty = await steve.interact(submission(view, "ULEAD", []));
  assert.equal(empty.body?.response_action, "errors");
  assert.match(text(empty.body), new RegExp(`Pick at least one ${word}`));
});
