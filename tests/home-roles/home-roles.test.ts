/**
 * Decision 94: the Home tab by role, and cards as Slack Work Objects. Expected
 * results come from the decision, the contract and the fixture: the desk's own
 * lists decide the role (an executive from listExecs, a manager from the
 * rooms); the Home tab carries links only; a Work Object shows a card in full
 * only where the desk shows it to that person, and an edit saved in its
 * flexpane is checked by the desk before it is filed.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { roleOf } from "../../agent/lib/home.ts";
import { ENTITY_TYPE, REF_TYPE, WORDING } from "../../agent/lib/work-objects.ts";
import type { Card, Room } from "../../agent/lib/desk-types.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { blockLines } from "../support/blocks.ts";
import { signed, startSteve } from "../support/harness.ts";

const owner = "slack:TTEST:UOWNER";
const lead = "slack:TTEST:ULEAD";
const reviewer = "slack:TTEST:UREVIEW";
const legal = "slack:TTEST:ULEGAL";
const now = Date.parse("2026-12-02T14:02:00Z");
const publicUrl = "https://desk.example.test";
const link = (id: string) => `${publicUrl}/desk/cards/${id}`;
const text = (value: unknown) => JSON.stringify(value);
const parse = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>;

async function setUp(t: TestContext, env: Record<string, string> = {}) {
  t.mock.timers.enable({ apis: ["Date"], now });
  return startSteve(t, {
    actors: { [owner]: "p-owner", [lead]: "p-lead", [reviewer]: "p-reviewer", [legal]: "p-legal", "slack:TTEST:UAPPROVE": "p-approver" },
    now, publicUrl, env,
  });
}

async function home(steve: Awaited<ReturnType<typeof setUp>>, user: string) {
  const body = JSON.stringify({
    type: "event_callback", event_id: "EHOME" + Math.random(), team_id: "TTEST", api_app_id: "ASTEVE",
    event: { type: "app_home_opened", user, channel: "D" + user, tab: "home" },
  });
  await steve.deliver(signed(body, "application/json"));
  const view = steve.calls.filter(call => call.method === "views.publish").at(-1)!;
  return parse(view.body.view) as { blocks: { type: string; elements?: { type: string; url?: string; action_id?: string }[] }[] };
}

test("the desk's own lists decide the role", () => {
  const rooms = [{ managers: [lead] }] as Room[];
  assert.equal(roleOf(owner, { execs: [owner], rooms }), "exec");
  assert.equal(roleOf(lead, { execs: [owner], rooms }), "manager");
  assert.equal(roleOf(reviewer, { execs: [owner], rooms }), "member");
});

test("an executive sees each group's status, the schedule and a link to the brief", async t => {
  const steve = await setUp(t);
  const view = await home(steve, "UOWNER");
  const lines = blockLines(view.blocks).join("\n");
  assert.match(lines, /🏛️ At a glance/);
  // c-102 is an open crisis in the fixture's war room group.
  const group = fixture.groups.find(entry => entry.id === fixture.warrooms[0].group)!.label;
  assert.match(lines, new RegExp(`🔴 \\*${group}\\*: crisis, war room open`));
  assert.match(lines, /🗓️ \*Cedarline\*: 3 scheduled, 2 waiting for approval/);
  const brief = view.blocks.flatMap(block => block.elements ?? []).find(element => element.action_id === "steve.home.brief")!;
  assert.equal(brief.url, "https://slack.com/app_redirect?app=ASTEVE&team=TTEST");
});

test("a room manager sees the team's load, the deadline risk and the rooms", async t => {
  const steve = await setUp(t);
  const lines = blockLines((await home(steve, "ULEAD")).blocks).join("\n");
  assert.match(lines, /🧭 Your team/);
  assert.match(lines, /<@UREVIEW>: 3 waiting · 🔴 1 urgent/);
  assert.match(lines, /⏰ Deadline risk: <@UREVIEW>/);
  assert.match(lines, /#steve-escalations · \d+ cards?/);
  assert.match(lines, /🔴 #steve-report · 5 waiting · 1 held/);
  assert.doesNotMatch(lines, /At a glance/);
});

// Decision 95: a teammate Slack can't mention here is named, not "Someone".
test("a manager sees a teammate from elsewhere by the name the desk gives, not as someone", async t => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const steve = await startSteve(t, {
    actors: { [owner]: "p-owner", [lead]: "p-lead", "slack:TOTHER:UFAR": "p-reviewer", [legal]: "p-legal", "slack:TTEST:UAPPROVE": "p-approver" },
    now, publicUrl,
  });
  const name = fixture.people.find(person => person.id === "p-reviewer")!.display_name;
  const lines = blockLines((await home(steve, "ULEAD")).blocks).join("\n");
  assert.match(lines, new RegExp(`${name}: 3 waiting`));
  assert.match(lines, new RegExp(`Deadline risk: ${name}`));
  assert.doesNotMatch(lines, /Someone/);
});

test("anyone else sees what is due soon and what they have going out, below their queue", async t => {
  const steve = await setUp(t);
  const lines = blockLines((await home(steve, "UREVIEW")).blocks);
  assert.equal(lines[0], "*3 waiting for you*", "the queue stays first");
  const all = lines.join("\n");
  assert.match(all, /⏰ Due soon/);
  assert.match(all, /🗓️ Going out in the next day\*\n• Trail season kickoff: carousel of five routes · Instagram · <!date\^\d+\^/);
  assert.doesNotMatch(all, /How to wash a down jacket/, "more than a day away");
});

test("every button on the Home tab is a link, since a click there never reaches Steve", async t => {
  const steve = await setUp(t);
  for (const user of ["UOWNER", "ULEAD", "UREVIEW"]) {
    const buttons = (await home(steve, user)).blocks.flatMap(block => block.elements ?? []).filter(element => element.type === "button");
    assert.ok(buttons.length);
    for (const button of buttons) assert.ok(button.url, `${user}: ${button.action_id}`);
  }
});

const shared = (channel: string, url: string, user = "UREVIEW") => ({
  type: "link_shared", user, channel, message_ts: "1796220300.000100", links: [{ url, domain: "desk.example.test" }],
});
const unfurlCall = (steve: Awaited<ReturnType<typeof setUp>>) => steve.calls.filter(call => call.method === "chat.unfurl").at(-1)!;

test("with Work Objects on, a card link unfurls as a task entity, full only in the sharer's own DM", async t => {
  const steve = await setUp(t, { STEVE_WORK_OBJECTS: "1" });
  const card = fixture.cards.find(entry => entry.id === "c-101")!;
  await steve.event(shared("DUREVIEW", link("c-101")));
  const [own] = (parse(unfurlCall(steve).body.metadata) as { entities: Record<string, any>[] }).entities;
  assert.equal(own.entity_type, ENTITY_TYPE);
  assert.deepEqual(own.external_ref, { id: "c-101", type: REF_TYPE });
  assert.equal(own.app_unfurl_url, link("c-101"));
  assert.equal(own.entity_payload.attributes.title.text, card.title);

  await steve.event(shared("C0SHARED", link("c-101")));
  const metadata = text(unfurlCall(steve).body.metadata);
  assert.match(metadata, /A decision on the desk/);
  for (const words of [card.title, card.item.text, card.why]) assert.ok(!metadata.includes(words), words);
});

test("with Work Objects off, unfurls carry no entity", async t => {
  const steve = await setUp(t);
  await steve.event(shared("DUREVIEW", link("c-101")));
  assert.equal(unfurlCall(steve).body.metadata, undefined);
});

const details = (user: string, id = "c-101") => ({
  type: "entity_details_requested", user, trigger_id: "9.8.7", external_ref: { id, type: REF_TYPE },
  entity_url: link(id), app_unfurl_url: link(id), channel: "C0SHARED", message_ts: "1796220300.000100",
});

test("opening a Work Object shows the card, its history and an editable wording, as the desk shows it to that person", async t => {
  const steve = await setUp(t, { STEVE_WORK_OBJECTS: "1" });
  const card = fixture.cards.find(entry => entry.id === "c-101")!;
  await steve.event(details("UREVIEW"));
  const call = steve.calls.find(entry => entry.method === "entity.presentDetails")!;
  assert.equal(call.body.trigger_id, "9.8.7");
  const metadata = parse(call.body.metadata) as Record<string, any>;
  assert.equal(metadata.entity_payload.attributes.title.text, card.title);
  assert.equal(metadata.entity_payload.fields.description.value, card.item.text);
  const fields = metadata.entity_payload.custom_fields as { key: string; value: string; edit?: { enabled: boolean } }[];
  assert.deepEqual(fields.map(field => field.key), ["why", WORDING, "history"]);
  assert.equal(fields[1].value, card.choices[0].text);
  assert.equal(fields[1].edit?.enabled, true);

  // Someone the desk doesn't show the card to sees nothing of it.
  await steve.event(details("USTRANGER"));
  const refused = steve.calls.filter(entry => entry.method === "entity.presentDetails").at(-1)!;
  assert.equal(refused.body.metadata, undefined);
  assert.match(text(refused.body.error), /restricted/);
  for (const words of [card.title, card.item.text]) assert.ok(!text(refused.body).includes(words));
});

function editSubmission(value: string, user = "UREVIEW") {
  return {
    type: "view_submission", user: { id: user, team_id: "TTEST" }, team: { id: "TTEST" },
    view: { id: "V0ENTITY", type: "entity_detail", callback_id: "", private_metadata: "",
      external_ref: { id: "c-101", type: REF_TYPE }, entity_url: link("c-101"),
      state: { values: { [WORDING]: { [`${WORDING}.input`]: { type: "plain_text_input", value } } } } },
  };
}

test("an edit saved in the flexpane is checked by the desk, then filed as the person's decision", async t => {
  const steve = await setUp(t, { STEVE_WORK_OBJECTS: "1" });
  const refused = await steve.interact(editSubmission("We guarantee it ships today."));
  assert.equal(refused.body?.response_action, "errors");
  assert.match(text(refused.body), /makes a promise/);
  assert.equal((await steve.deskRead("/v1/cards/c-101", reviewer) as Card).version, "1", "nothing filed");

  const saved = await steve.interact(editSubmission("Sorry for the wait. Send us your order number and we will check today."));
  assert.equal(saved.status, 200);
  assert.notEqual(saved.body?.response_action, "errors");
  const after = await steve.deskRead("/v1/cards/c-101", reviewer) as Card;
  assert.notEqual(after.version, "1");
  assert.notEqual(after.state, "waiting");
});

// Decision 99: found live on 7 December 2026. Slack refused every Work Object
// with "steve.card": `external_ref.type` must match the pattern Slack gave.
test("the Work Object reference type is one Slack accepts", () => {
  assert.match(REF_TYPE, /^[0-9a-zA-Z\-_:!/=]+$/);
});

test("when Slack refuses the Work Object, the card link still gets its plain preview", async t => {
  t.mock.timers.enable({ apis: ["Date"], now });
  const steve = await startSteve(t, {
    actors: { [reviewer]: "p-reviewer" }, now, publicUrl, env: { STEVE_WORK_OBJECTS: "1" },
    reply: (method, body) => method === "chat.unfurl" && body.metadata ? { ok: false, error: "error_processing_metadata" } : { ok: true },
  });
  await steve.event(shared("C0SHARED", link("c-101")));
  const unfurls = steve.calls.filter(call => call.method === "chat.unfurl");
  assert.equal(unfurls.length, 2);
  assert.ok(unfurls[0].body.metadata, "the Work Object is tried first");
  assert.equal(unfurls[1].body.metadata, undefined, "then the preview alone");
  assert.deepEqual(Object.keys(parse(unfurls[1].body.unfurls)), [link("c-101")]);
});
