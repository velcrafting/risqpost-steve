/**
 * Decision 92: a listening spike opens the war room. Expected results come from
 * the decision, the contract and the fixture's spike: the desk flags or makes a
 * crisis card and says so with a signed `listening.spike` event; Steve opens the
 * war room by himself, puts a chart of the spike in the incident canvas and
 * tells the room.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import eventsChannel from "../../agent/channels/desk-events.ts";
import { botRequest } from "../../agent/lib/card-follow.ts";
import { memoryTrailStore, setTrailStore } from "../../agent/lib/card-trail.ts";
import { signedEvent, verifyEvent } from "../../agent/lib/desk-events.ts";
import type { WarRoom } from "../../agent/lib/desk-types.ts";
import { announceSpike, sparkline, syncWarRooms } from "../../agent/lib/warroom.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Fixture } from "../../standin/desk.ts";
import { createStandin, SPIKE_PATH } from "../../standin/server.ts";
import { assertResponse } from "../standin/schema.ts";
import { startSteve } from "../support/harness.ts";
import { slackWorld } from "../support/slack-world.ts";

const lead = "slack:TTEST:ULEAD";
const now = Date.parse("2026-12-02T14:02:00Z");
const name = "warroom-cedarline-20261202";
const token = "spike-test-credential";
const text = (value: unknown) => JSON.stringify(value);
const spike = (fixture as unknown as { warrooms: { id: string; spike: { label: string; current: number; baseline: number } }[] }).warrooms[0];

test("a sparkline climbs from the lowest bar to the highest", () => {
  assert.equal(sparkline([1, 1, 2, 8]), "▁▁▂█");
  assert.equal(sparkline([5, 5]), "▁▁");
  assert.equal(sparkline([]), "");
});

test("the stand-in fires a made-up spike: a new crisis card, and the war room carries the signal", async t => {
  const secret = "spike-events-secret";
  const sent: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init));
    return new Response(null, { status: 202 });
  });
  const standin = createStandin({
    fixture: fixture as Fixture, actors: { [lead]: "p-lead" }, token, now: () => now,
    events: { url: "https://steve.invalid/eve/v1/desk-events", secret },
  });
  const call = (path: string, method: string, body?: unknown) => standin.handle(new Request("http://desk.invalid" + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Authorization: `Bearer ${token}`, "X-Desk-Actor": lead, "content-type": "application/json" },
  }), { waitUntil: () => undefined });

  const before = await (await call("/v1/warrooms", "GET")).json() as { warrooms: WarRoom[] };
  assert.equal(before.warrooms[0].signal, undefined, "no signal before a spike");
  const unsigned = await standin.handle(new Request("http://desk.invalid" + SPIKE_PATH, { method: ["PO", "ST"].join("") }), { waitUntil: () => undefined });
  assert.equal(unsigned.status, 401);

  const fired = await call(SPIKE_PATH, ["PO", "ST"].join(""), {});
  assert.equal(fired.status, 201);
  const { warroom_id, card_id } = await fired.json() as { warroom_id: string; card_id: string };
  assert.equal(warroom_id, spike.id);

  const after = await (await call("/v1/warrooms", "GET")).json() as { warrooms: WarRoom[] };
  assertResponse("GET", "/v1/warrooms", 200, after);
  const room = after.warrooms.find(entry => entry.id === spike.id)!;
  assert.ok(room.crisis && room.card_ids.includes(card_id));
  assert.equal(room.signal?.label, spike.spike.label);
  assert.equal(room.signal?.delta_percent, Math.round((spike.spike.current - spike.spike.baseline) / spike.spike.baseline * 100));
  assert.equal((await (await call(`/v1/cards/${card_id}`, "GET")).json() as { crisis?: boolean }).crisis, true);

  // One signed change for the new card and one signed spike.
  await new Promise(resolve => setImmediate(resolve));
  const events = await Promise.all(sent.map(async request => verifyEvent(request.headers, await request.text(), secret, now)));
  assert.deepEqual(events.map(event => event?.type).sort(), ["card.changed", "listening.spike"]);
  assert.equal(events.find(event => event?.type === "listening.spike")?.["warroom_id" as never], spike.id);
});

async function setUp(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now });
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const world = slackWorld({ created: now / 1000 });
  const steve = await startSteve(t, {
    actors: { [lead]: "p-lead", "slack:TTEST:UOWNER": "p-owner", "slack:TTEST:UREVIEW": "p-reviewer", "slack:TTEST:UAPPROVE": "p-approver", "slack:TTEST:ULEGAL": "p-legal" },
    reply: world.reply, now,
  });
  return { steve, world };
}

test("a spike opens the war room by itself, with a chart in the incident canvas and a word in the room", async t => {
  const { steve, world } = await setUp(t);
  assert.equal((await steve.deskWrite(SPIKE_PATH, lead, {})).status, 201);
  assert.equal(await announceSpike(botRequest, spike.id, new Date(now)), "opened");

  const room = world.byName(name)!;
  assert.ok(room, "the war room is open");
  const canvas = world.canvases.get(room.canvas!)!.markdown;
  assert.match(canvas, /## 📈 Listening spike/);
  assert.match(canvas, /[▁▂▃▄▅▆▇█]{4,}/, "a sparkline");
  assert.match(canvas, /\| Now \| 1,120 \| █{20} \|/, "the series as bars");
  assert.ok(canvas.indexOf("Listening spike") < canvas.indexOf("## Roles"), "the spike comes first");

  const said = steve.calls.filter(({ method, body }) => method === "chat.postMessage" && body.channel === room.id).map(({ body }) => text(body));
  assert.ok(said.some(message => /📈 \*Listening spike\.\*/.test(message) && /St\. Eve/.test(message)));

  // A second word from listening keeps the same room.
  assert.equal(await announceSpike(botRequest, spike.id, new Date(now)), "already");
  assert.equal(steve.calls.filter(({ method }) => method === "conversations.create").length, 1);
  assert.equal(await announceSpike(botRequest, "wr-nowhere", new Date(now)), "unknown");
});

test("the events route hands a spike to Steve without waking the card watchers", async t => {
  const secret = "route-secret";
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { ...originalEnv, DESK_EVENTS_SECRET: secret };
  const route = (eventsChannel as unknown as { routes: { handler: (request: Request, ctx: unknown) => Promise<Response> }[] }).routes[0];
  const tasks: Promise<unknown>[] = [];
  const { body, headers } = signedEvent({ id: `${spike.id}:1`, type: "listening.spike", warroom_id: spike.id, at: new Date(now).toISOString() }, secret);
  const response = await route.handler(new Request("https://steve.invalid/eve/v1/desk-events", { method: ["PO", "ST"].join(""), headers, body }), {
    experimental: { subscriptions: { emit: () => assert.fail("a spike is not a card change") } },
    waitUntil: (task: Promise<unknown>) => { tasks.push(task.catch(() => undefined)); },
  });
  assert.equal(response.status, 202);
  assert.equal(tasks.length, 1);
  await Promise.all(tasks);
});

// Decision 95: a spike after today's war room was stood down opens a fresh one.
test("a spike after today's war room was stood down reopens it under a new name, and the pulse leaves it alone", async t => {
  const { steve, world } = await setUp(t);
  assert.equal((await steve.deskWrite(SPIKE_PATH, lead, {})).status, 201);
  assert.equal(await announceSpike(botRequest, spike.id, new Date(now)), "opened");
  const first = world.byName(name)!;
  // Stood down: the channel is archived for the day.
  first.archived = true;

  assert.equal(await announceSpike(botRequest, spike.id, new Date(now)), "opened");
  const second = world.byName(`${name}-2`);
  assert.ok(second && !second.archived, "a second room for the same day");
  const canvas = world.canvases.get(second.canvas!)!.markdown;
  assert.match(canvas, /## 📈 Listening spike/);

  // Another word from listening keeps the reopened room rather than making a third.
  assert.equal(await announceSpike(botRequest, spike.id, new Date(now)), "already");
  assert.equal(world.byName(`${name}-3`), undefined);

  // Stood down again: the pulse keeps it down until tomorrow; only a new spike reopens.
  second.archived = true;
  await syncWarRooms(botRequest, new Date(now));
  assert.equal(world.byName(`${name}-3`), undefined);
});
