import assert from "node:assert/strict";
import { test } from "node:test";
import { dmLink, drawHome } from "../../agent/lib/home.ts";
import { blockLines } from "../support/blocks.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { cardStrings, signed, startSteve } from "../support/harness.ts";

const opened = (user = "UREVIEW") => ({ type: "app_home_opened", user, channel: "DUREVIEW", tab: "home" });

function publishedViews(calls: { method: string; body: Record<string, unknown> }[]) {
  return calls.filter(call => call.method === "views.publish");
}

test("opening Steve's Home tab publishes that person's queue, urgent first, in local time", async t => {
  const steve = await startSteve(t);
  const body = JSON.stringify({
    type: "event_callback", event_id: "EHOME", team_id: "TTEST", api_app_id: "ASTEVE", event: opened(),
  });
  assert.equal(await steve.deliver(signed(body, "application/json")), 200);
  assert.deepEqual(steve.turns, []);
  const [view] = publishedViews(steve.calls);
  assert.equal(view.body.user_id, "UREVIEW");
  const { type, blocks } = JSON.parse(String(view.body.view));
  assert.equal(type, "home");
  const lines = blockLines(blocks);
  assert.equal(lines[0], "*3 waiting for you*");
  assert.match(lines[1], /^🔴 1 urgent · The oldest (is|was) due <!date\^\d+\^\{date_short_pretty\} at \{time\}\|[^>]+>, in your local time$/);
  // The urgent card comes first, and every deadline is a local-time token.
  const urgent = fixture.cards.find(card => card.priority === "urgent" && card.waiting_on === "p-reviewer")!;
  const group = fixture.groups.find(group => group.id === urgent.group)!;
  assert.equal(lines[2], urgent.title);
  assert.ok(lines[3].startsWith("🔴 Urgent · "));
  assert.ok(lines[3].endsWith(", in your local time · " + group.label));
  const button = blocks.find((block: { type: string }) => block.type === "actions").elements[0];
  assert.equal(button.url, "https://slack.com/app_redirect?app=ASTEVE&team=TTEST");
});

test("the Home tab is the person's own: another person's cards never appear", async t => {
  const steve = await startSteve(t, { actors: { "slack:TTEST:ULEGAL": "p-legal", "slack:TTEST:UREVIEW": "p-reviewer" } });
  await steve.event(opened("ULEGAL"));
  const [view] = publishedViews(steve.calls);
  const json = String(view.body.view);
  for (const text of cardStrings()) assert.ok(!json.includes(text), "shown to the wrong person: " + text);
  assert.deepEqual(blockLines(JSON.parse(json).blocks), ["*Nothing is waiting for you.*", "Even St. Eve takes the afternoon off."]);
});

test("someone the desk doesn't know sees the desk's words and no cards", async t => {
  const steve = await startSteve(t);
  await steve.event(opened("USTRANGER"));
  const [view] = publishedViews(steve.calls);
  const lines = blockLines(JSON.parse(String(view.body.view)).blocks);
  assert.equal(lines[0], "*Steve*");
  assert.match(lines[1], /does not know who you are/);
});

test("the Messages tab and other events publish nothing", async t => {
  const steve = await startSteve(t);
  await steve.event({ ...opened(), tab: "messages" });
  await steve.event({ type: "team_join", user: { id: "UNEW" } });
  assert.deepEqual(publishedViews(steve.calls), []);
});

test("the DM link uses only well-formed Slack IDs", () => {
  assert.equal(dmLink("TTEST", "ASTEVE", "DX"), "https://slack.com/app_redirect?app=ASTEVE&team=TTEST");
  assert.equal(dmLink("TTEST", undefined, "DUREVIEW"), "https://slack.com/app_redirect?channel=DUREVIEW&team=TTEST");
  assert.equal(dmLink("TTEST", "A?x=1", "C123"), undefined);
  assert.equal(dmLink(undefined, "ASTEVE", "D1"), undefined);
  assert.ok(!JSON.stringify(drawHome([], new Date())).includes("app_redirect"));
});
