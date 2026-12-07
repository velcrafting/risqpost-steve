/**
 * Decision 87: the executive brief. Expected results come from the decision
 * and the fixture (c-101 arrived 20 minutes before the stand-in started).
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { briefFacts, drawBrief, headline, narrate, scheduledPeriod, sendBriefs, templateNarrative, type BriefFacts } from "../../agent/lib/brief.ts";
import { botRequest } from "../../agent/lib/card-follow.ts";
import type { Card, Receipt } from "../../agent/lib/desk-types.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { startSteve } from "../support/harness.ts";
import { slackWorld } from "../support/slack-world.ts";

const owner = "slack:TTEST:UOWNER";
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const now = Date.parse("2026-12-02T14:02:00Z");
const label = (id: string) => fixture.groups.find(group => group.id === id)!.label;
const text = (value: unknown) => JSON.stringify(value);

async function setUp(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const world = slackWorld();
  const steve = await startSteve(t, { actors: { [owner]: "p-owner", [reviewer]: "p-reviewer", [approver]: "p-approver" }, reply: world.reply, now });
  return { steve, world };
}

async function decideC101(steve: Awaited<ReturnType<typeof startSteve>>) {
  assert.equal((await steve.deskWrite("/v1/cards/c-101/decisions", reviewer, { version: "1", choice_id: "a" })).status, 200);
  assert.equal((await steve.deskWrite("/v1/cards/c-101/decisions", approver, { version: "2", choice_id: "a" })).status, 200);
}

test("the schedule sends each executive a DM headline and a canvas only they can open", async t => {
  const { steve, world } = await setUp(t);
  await decideC101(steve);
  assert.deepEqual(await sendBriefs(botRequest, { now: new Date(now), period: "day", writer: null }), { sent: 1, failed: 0 });

  const [canvasId, canvas] = [...world.canvases].at(-1)!;
  assert.deepEqual(canvas.access, { UOWNER: "read" });
  // One final decision (the second approval), 20 minutes after the card arrived; nothing escalated or late.
  const expected = `${label(fixture.cards.find(entry => entry.id === "c-101")!.group)} today: 1 decision, median 20 min, 0 escalations, 0 misses`;
  assert.ok(canvas.markdown.startsWith(`# 📰 ${expected}`), canvas.markdown.slice(0, 120));
  assert.match(canvas.markdown, /## Who carried the load\n\n- Mara Quill: 1 action\n- Ilya Brandt: 1 action/);
  assert.match(canvas.markdown, /## Waiting on you\n\n- \*\*/, "the owner's own waiting cards");
  assert.match(canvas.markdown, /## The desk now/);
  assert.match(canvas.markdown, /Filed by Steve\. Blessed by St\. Eve\./);

  const dm = steve.calls.find(({ method, body }) => method === "chat.postMessage" && body.channel === "DUOWNER")!;
  assert.ok(text(dm.body).includes(expected));
  assert.ok(text(dm.body).includes(`https://app.slack.com/docs/TTEST/${canvasId}`));
});

test("/steve brief week answers privately with the asker's own brief", async t => {
  const { steve, world } = await setUp(t);
  await decideC101(steve);
  await steve.command("brief week", { user: "UREVIEW" });
  const reply = text(steve.responses.at(-1)!.body);
  assert.match(reply, /this week: 1 decision/);
  assert.match(reply, /Read the brief/);
  assert.deepEqual([...world.canvases.values()].at(-1)!.access, { UREVIEW: "read" });
});

const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const person = (id: string, display_name: string) => ({ id, display_name });
function receipt(id: string, card_id: string, minutes: number, fields: Partial<Receipt>): Receipt {
  return { id, card_id, action: "decide", outcome: "done", actor: person("p-a", "Ada"), at: at(minutes), summary: `${id} summary`, ...fields };
}
const card = (id: string, arrived: number, due: number, state: Card["state"] = "done") => ({
  id, title: `Title ${id}`, group: "Support", priority: "normal", version: "1", state, due_at: at(due),
  item: { text: "x", at: at(arrived) }, why: "", choices: [], allowed: [], escalation_reasons: [],
}) as Card;

test("the numbers: final decisions, the median from arrival, escalations, misses, load and risks", () => {
  const cards = new Map([
    ["k1", card("k1", -30, 60)], ["k2", card("k2", -10, -5)], ["k3", card("k3", -60, -1, "waiting")],
  ]);
  const receipts = [
    receipt("r1", "k1", 0, {}),
    receipt("r2", "k2", 0, { actor: person("p-b", "Ben") }),
    receipt("r3", "k3", -2, { action: "escalate", outcome: "escalated" }),
    receipt("r4", "k1", -5, { outcome: "awaiting_approval" }),
  ];
  const facts = briefFacts("week", receipts, cards, [], new Date(now));
  assert.equal(facts.scope, "Support");
  assert.equal(facts.decisions, 2);
  assert.equal(facts.medianMinutes, 20, "30 and 10 minutes");
  assert.equal(facts.escalations, 1);
  assert.equal(facts.misses, 2, "k2 decided after its due time, k3 still open past it");
  assert.deepEqual(facts.load, [{ name: "Ada", actions: 3 }, { name: "Ben", actions: 1 }]);
  assert.deepEqual(facts.risks.map(risk => risk.title), ["Title k3"]);
  assert.equal(headline(facts), "Support this week: 2 decisions, median 20 min, 1 escalation, 2 misses");
});

const facts: BriefFacts = {
  period: "day", scope: "Support", decisions: 3, medianMinutes: 12, escalations: 0, misses: 1,
  load: [{ name: "Ada", actions: 4 }], risks: [{ at: at(0), title: "A secret card title", what: "held" }], waiting: [],
};

test("the narrative: the model gets numbers and names only, and the template stands in when it fails or is off", async () => {
  let prompt = "";
  const written = await narrate(facts, async (_instructions, given) => { prompt = given; return "  Three calm decisions.  "; });
  assert.deepEqual(written, { text: "Three calm decisions.", by: "model" });
  assert.equal(prompt.includes("A secret card title"), false);
  assert.match(prompt, /"decisions":3/);

  assert.deepEqual(await narrate(facts, async () => { throw new Error("model down"); }), { text: templateNarrative(facts), by: "template" });
  assert.deepEqual(await narrate(facts, null), { text: templateNarrative(facts), by: "template" });
  assert.equal(templateNarrative(facts),
    "Support made 3 decisions today, with a median of 12 minutes from arrival to decision. Nothing needed escalating. 1 deadline slipped. Ada carried the most, with 4 actions. Nothing waits on you.");
});

test("a risk line gives its time once, even when the desk's summary ends with it", () => {
  const markdown = drawBrief({ ...facts, risks: [
    { at: "2026-12-06T06:47:00Z", title: "A late order", what: "Ilya Brandt escalated the card (Needs the team lead) · 06:47" },
    { at: "2026-12-06T19:28:00Z", title: "A dispute", what: "Mara Quill held the card · 19:28 UTC" },
    { at: "2026-12-06T20:00:00Z", title: "A refund", what: "Dana Okafor declined the decision" },
  ] }, "Calm.", new Date(now));
  assert.match(markdown, /^- 06:47 UTC · \*\*A late order\*\* · Ilya Brandt escalated the card \(Needs the team lead\)$/m);
  assert.match(markdown, /^- 19:28 UTC · \*\*A dispute\*\* · Mara Quill held the card$/m);
  assert.match(markdown, /^- 20:00 UTC · \*\*A refund\*\* · Dana Okafor declined the decision$/m);
});

test("Monday's brief covers the week; other weekdays, the day", () => {
  assert.equal(scheduledPeriod(new Date("2026-12-07T08:30:00Z")), "week");
  assert.equal(scheduledPeriod(new Date("2026-12-08T08:30:00Z")), "day");
});

// Seen live: "median 3795 min", and "due 02:28 UTC" for a card due days ago.
test("a long median reads in hours or days, and a due time carries its day and says when it has passed", async () => {
  assert.match(headline({ ...facts, medianMinutes: 45 }), /median 45 min/);
  assert.match(headline({ ...facts, medianMinutes: 150 }), /median 2\.5 h/);
  assert.match(headline({ ...facts, medianMinutes: 3795 }), /median 2\.6 days/);
  assert.match(templateNarrative({ ...facts, medianMinutes: 3795 }), /a median of 2\.6 days from arrival/);
  // Decision 97: seen live, the model's paragraph still said "3,795 minutes"; it now gets the spoken median.
  let prompt = "";
  await narrate({ ...facts, medianMinutes: 3795, waiting: [{ title: "Late one", due_at: "2026-11-30T02:28:00Z", urgent: false }] },
    async (_instructions, given) => { prompt = given; return "Calm."; });
  assert.match(prompt, /"median_time_to_decide":"2\.6 days"/);
  assert.doesNotMatch(prompt, /3795/);
  assert.match(prompt, /"waiting_overdue":1/);
  const markdown = drawBrief({ ...facts, waiting: [
    { title: "Late one", due_at: "2026-11-30T02:28:00Z", urgent: false },
    { title: "Later today", due_at: "2026-12-02T18:00:00Z", urgent: false },
    { title: "Tomorrow", due_at: "2026-12-03T09:15:00Z", urgent: true },
  ] }, "Calm.", new Date(now));
  assert.match(markdown, /^- \*\*Late one\*\* · ⏰ overdue, due 30 Nov 02:28 UTC$/m);
  assert.match(markdown, /^- \*\*Later today\*\* · due 18:00 UTC$/m);
  assert.match(markdown, /^- 🔴 \*\*Tomorrow\*\* · due 3 Dec 09:15 UTC$/m);
});
