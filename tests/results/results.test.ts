/**
 * Decision 91: results come back. Expected results come from the decision and
 * the contract: the desk reports how a decided card landed; Steve tells the
 * person who decided it, and those who followed it, in the card's own thread,
 * and the brief and the command center gain a results section.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import eventsChannel from "../../agent/channels/desk-events.ts";
import { buildBrief } from "../../agent/lib/brief.ts";
import { CARD_ACTIONS } from "../../agent/lib/card-actions.ts";
import { followChange } from "../../agent/lib/card-follow.ts";
import { memoryTrailStore, readTrail, setTrailStore } from "../../agent/lib/card-trail.ts";
import { drawCommandCenter } from "../../agent/lib/command-center.ts";
import { signedEvent, verifyEvent } from "../../agent/lib/desk-events.ts";
import type { CardResult } from "../../agent/lib/desk-types.ts";
import { deliverResults } from "../../agent/lib/results.ts";
import type { Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { assertResponse } from "../standin/schema.ts";
import { signingSecret, startSteve } from "../support/harness.ts";
import { signSlackAction } from "../support/sign-slack.ts";

const owner = "slack:TTEST:UOWNER";
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const now = Date.parse("2026-12-02T14:02:00Z");
const cardTs = "1796220200.000001";
const threadTs = "1796220200.000001";
const token = "results-test-credential";
const text = (value: unknown) => JSON.stringify(value);

function desk(t: TestContext, options: { later?: Parameters<typeof createStandin>[0]["later"]; events?: { url: string; secret: string } } = {}) {
  let clock = now;
  const standin = createStandin({
    fixture: fixture as Fixture, actors: { [owner]: "p-owner", [reviewer]: "p-reviewer" }, token, now: () => clock, ...options,
  });
  const call = async (path: string, actor: string, body?: unknown) => {
    const response = await standin.handle(new Request("http://desk.invalid" + path, {
      method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: `Bearer ${token}`, "X-Desk-Actor": actor, "Idempotency-Key": `results-${Math.random()}`, "content-type": "application/json" },
    }), { waitUntil: () => undefined });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { call, advance: (minutes: number) => { clock += minutes * 60_000; } };
}

test("the desk has results for a decided card only some minutes after the decision", async t => {
  const { call, advance } = desk(t);
  assert.equal((await call("/v1/cards/c-201/results", owner)).status, 404, "not decided yet");
  assert.equal((await call("/v1/cards/c-201/decisions", owner, { version: "1", choice_id: "a" })).body.outcome, "done");
  assert.equal((await call("/v1/cards/c-201/results", owner)).status, 404, "too soon");
  advance(2);
  const results = await call("/v1/cards/c-201/results", owner);
  assert.equal(results.status, 200);
  assertResponse("GET", "/v1/cards/c-201/results", 200, results.body);
  const result = results.body as unknown as CardResult;
  assert.ok(result.reach > 0 && result.engagement > 0 && result.engagement < result.reach);
  assert.equal((await call("/v1/cards/c-201/results", owner)).body.reach, result.reach, "the same made-up numbers every time");
  // Someone who can't see the card gets no results for it either.
  assert.equal((await call("/v1/cards/c-201/results", reviewer)).status, 404);
});

test("the stand-in says when results are in, signed like a change, after the wait", async t => {
  const secret = "results-events-secret";
  const scheduled: { task: () => Promise<void>; ms: number }[] = [];
  const sent: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(new Request(input, init));
    return new Response(null, { status: 202 });
  });
  const { call } = desk(t, { events: { url: "https://steve.invalid/eve/v1/desk-events", secret }, later: (task, ms) => scheduled.push({ task, ms }) });
  await call("/v1/cards/c-201/decisions", owner, { version: "1", choice_id: "a" });
  assert.deepEqual(scheduled.map(({ ms }) => ms), [2 * 60_000]);
  await scheduled[0].task();
  const results = sent.filter(request => request.headers.get("X-Desk-Signature"));
  const events = await Promise.all(results.map(async request => verifyEvent(request.headers, await request.text(), secret, Number(request.headers.get("X-Desk-Timestamp")) * 1000)));
  assert.deepEqual(events.map(event => event?.type), ["card.changed", "card.results"]);
  assert.deepEqual(events[1], { id: "c-201:results", type: "card.results", card_id: "c-201", at: new Date(now + 2 * 60_000).toISOString() });
});

async function steveWith(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now });
  setTrailStore(memoryTrailStore());
  t.after(() => setTrailStore(undefined));
  const steve = await startSteve(t, { actors: { [owner]: "p-owner", [reviewer]: "p-reviewer", [approver]: "p-approver" }, resultsAfterMinutes: 0, now });
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  const request = async (method: string, body: unknown) => {
    sent.push({ method, body: body as Record<string, unknown> });
    return { ok: true, ts: "1796220300.000001" };
  };
  return { steve, sent, request };
}

test("the person who decided hears how it landed, in the card's thread, once", async t => {
  const { steve, sent, request } = await steveWith(t);
  assert.equal(await steve.deliver(signSlackAction(signingSecret, {
    actionId: CARD_ACTIONS.decide, value: JSON.stringify({ cardId: "c-201", version: "1", choiceId: "a" }),
    userId: "UOWNER", messageTs: cardTs, threadTs, label: "Approve 1",
  })), 200);
  assert.deepEqual((await readTrail("c-201")).results?.map(({ actor, channel, threadTs }) => ({ actor, channel, threadTs })),
    [{ actor: owner, channel: "DTEST", threadTs }]);

  assert.deepEqual(await deliverResults("c-201", request), ["told"]);
  assert.deepEqual(sent.map(({ method, body }) => [method, body.channel, body.thread_ts]), [["chat.postMessage", "DTEST", threadTs]]);
  assert.match(text(sent[0].body), /📈 \*How it landed\* · A question about your talk next week/);
  assert.match(text(sent[0].body), /Reach [\d,]+ · [\d,]+ engaged \(\d+\.\d%\) · /);
  // Told once: a repeated event says nothing more.
  assert.deepEqual(await deliverResults("c-201", request), []);
});

test("the events route hands a results event to the card's watchers", async t => {
  const secret = "route-secret";
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { ...originalEnv, DESK_EVENTS_SECRET: secret };
  const route = (eventsChannel as unknown as { routes: { handler: (request: Request, ctx: unknown) => Promise<Response> }[] }).routes[0];
  const tasks: Promise<unknown>[] = [];
  const { body, headers } = signedEvent({ id: "c-201:results", type: "card.results", card_id: "c-201", at: new Date(now).toISOString() }, secret);
  const response = await route.handler(new Request("https://steve.invalid/eve/v1/desk-events", { method: "POST", headers, body }), {
    experimental: { subscriptions: { emit: () => assert.fail("results are not a change") } },
    waitUntil: (task: Promise<unknown>) => { tasks.push(task.catch(() => undefined)); },
  });
  assert.equal(response.status, 202);
  assert.equal(tasks.length, 1);
  await Promise.all(tasks);
});

test("someone who passed a card on hears how it landed once it is decided", async t => {
  const { steve, request } = await steveWith(t);
  await steve.deliver(signSlackAction(signingSecret, {
    actionId: CARD_ACTIONS.decide, value: JSON.stringify({ cardId: "c-103", version: "1", choiceId: "a" }),
    messageTs: cardTs, threadTs, label: "Approve 1",
  }));
  assert.equal((await readTrail("c-103")).results?.length, 0, "a second approval is not a decision yet");
  const card = await steve.deskRead("/v1/cards/c-103", approver) as { version: string };
  await steve.deskWrite("/v1/cards/c-103/decisions", approver, { version: card.version, choice_id: "a" });
  await followChange("c-103", request);
  assert.deepEqual((await readTrail("c-103")).results?.map(({ actor }) => actor), [reviewer]);
});

test("the brief and the command center gain a results section", async t => {
  const { steve } = await steveWith(t);
  await steve.deskWrite("/v1/cards/c-201/decisions", owner, { version: "1", choice_id: "a" });
  let markdown = "";
  const outcome = await buildBrief({ request: async (method: string, body: Record<string, unknown>) => {
    if (method === "canvases.create") markdown = (body.document_content as { markdown: string }).markdown;
    return { ok: true, canvas_id: "F0BRIEF" };
  } } as never, { actor: owner, userId: "UOWNER", teamId: "TTEST", period: "day" }, { now: new Date(now), writer: null });
  assert.equal(outcome.kind, "created");
  assert.match(markdown, /## How it landed\n\n- \*\*A question about your talk next week\*\* · Reach [\d,]+ · [\d,]+ engaged/);

  const result: CardResult = { card_id: "c-9", at: new Date(now).toISOString(), reach: 4200, engagement: 210, sentiment: "positive" };
  const canvas = drawCommandCenter({ name: "steve-room", purpose: "", kind: "topic" }, {
    rows: [], feed: [], titles: new Map([["c-9", "A reply"]]), finished: new Set(["c-9"]), results: new Map([["c-9", result]]),
  }, "TTEST", new Date(now));
  assert.match(canvas, /## How it landed\n\n- \*\*A reply\*\* · Reach 4,200 · 210 engaged \(5\.0%\) · 😊 Positive/);
});
