/**
 * Decision 74: a hosted stand-in keeps its writes in a log, so a new instance
 * (a restart, a second region) carries on where the last one stopped.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fixtureJson from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Card, Receipt } from "../../agent/lib/desk-types.ts";
import { hostedActors } from "../../agent/channels/desk.ts";
import type { Fixture } from "../../standin/desk.ts";
import { createStandin, RESET_PATH, ROLE_PATH } from "../../standin/server.ts";
import { memoryStore, type LogStore } from "../../standin/store.ts";

const fixture = fixtureJson as Fixture;
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const visitor = "slack:TTEST:UVISIT";
const actors = { [reviewer]: "p-reviewer", [approver]: "p-approver" };
const credential = "standin-test-credential";
const start = Date.parse("2026-12-02T14:02:00Z");

function instance(store: LogStore, clock = { now: start }, publicUrl?: string) {
  const standin = createStandin({ fixture, actors, token: credential, now: () => clock.now, store, publicUrl });
  async function call(method: string, path: string, actor: string | null, body?: unknown, key?: string) {
    const headers = new Headers({ authorization: `Bearer ${credential}`, "content-type": "application/json" });
    if (actor) headers.set("x-desk-actor", actor);
    if (key) headers.set("idempotency-key", key);
    const response = await standin.handle(new Request(`http://127.0.0.1${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }
  return { call };
}

const decide = (version: string, key: string) => ({ body: { version, choice_id: "a" }, key });

test("a new instance replays the log: decisions, times and receipts survive a restart", async () => {
  const store = memoryStore();
  const clock = { now: start + 60_000 };
  const first = instance(store, clock);
  const { body } = decide("1", "review-c101");
  const proposed = await first.call("POST", "/v1/cards/c-101/decisions", reviewer, body, "review-c101");
  assert.equal(proposed.status, 200);
  assert.equal((proposed.body as Receipt).outcome, "awaiting_approval");

  clock.now = start + 3_600_000; // An hour later, a fresh instance.
  const second = instance(store, clock);
  const card = (await second.call("GET", "/v1/cards/c-101", approver)).body as Card;
  assert.equal(card.state, "awaiting_approval");
  assert.equal(card.version, "2");
  const activity = (await second.call("GET", "/v1/cards/c-101/activity", approver)).body.receipts as Receipt[];
  assert.deepEqual(activity.map(({ at }) => at), [(proposed.body as Receipt).at]);

  // The same idempotency key on the new instance returns the same receipt and changes nothing.
  const again = await second.call("POST", "/v1/cards/c-101/decisions", reviewer, body, "review-c101");
  assert.deepEqual(again.body, proposed.body);
});

test("two instances share one log: the one that saved second catches up first", async () => {
  const store = memoryStore();
  const a = instance(store);
  const b = instance(store);
  await b.call("GET", "/v1/waiting", reviewer); // b has loaded the empty log.
  assert.equal((await a.call("POST", "/v1/cards/c-101/decisions", reviewer, decide("1", "first-instance-1").body, "first-instance-1")).status, 200);
  // b's view is stale; its write must land on top of a's, not replace it.
  assert.equal((await b.call("POST", "/v1/cards/c-101/decisions", approver, decide("2", "second-instance-1").body, "second-instance-1")).status, 200);
  const loaded = await store.load();
  assert.deepEqual(loaded?.log.writes.map(({ key }) => key), ["first-instance-1", "second-instance-1"]);
  const fresh = instance(store);
  assert.equal(((await fresh.call("GET", "/v1/cards/c-101", approver)).body as Card).state, "done");
});

test("a refused write leaves the log alone", async () => {
  const store = memoryStore();
  const { call } = instance(store);
  assert.equal((await call("POST", "/v1/cards/c-101/decisions", approver, decide("1", "refused-1").body, "refused-1")).status, 403);
  assert.deepEqual((await store.load())?.log.writes, []);
});

test("a role switch is kept in the log and needs the desk credential", async () => {
  const store = memoryStore();
  const { call } = instance(store);
  assert.equal((await call("GET", "/v1/waiting", visitor)).status, 403);
  const switched = await call("PUT", ROLE_PATH, null, { actor: visitor, person: "p-approver" });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.person, "p-approver");
  assert.equal((await call("PUT", ROLE_PATH, null, { actor: visitor, person: "p-nobody" })).status, 422);

  const later = instance(store);
  assert.equal((await later.call("GET", "/v1/waiting", visitor)).status, 200);

  const standin = createStandin({ fixture, actors, token: credential, store });
  const anonymous = await standin.handle(new Request(`http://127.0.0.1${ROLE_PATH}`, {
    method: "PUT", body: JSON.stringify({ actor: visitor, person: "p-owner" }),
  }));
  assert.equal(anonymous.status, 401);
});

test("a public address with a path prefix carries through card links and link lookups", async () => {
  const publicUrl = "https://steve.example.test/eve/v1/";
  const { call } = instance(memoryStore(), { now: start }, publicUrl);
  const link = ((await call("GET", "/v1/cards/c-101", reviewer)).body as Card).link;
  assert.equal(link, "https://steve.example.test/eve/v1/desk/cards/c-101");
  const resolved = await call("GET", `/v1/links?url=${encodeURIComponent(link!)}`, reviewer);
  assert.deepEqual(resolved.body, { card_id: "c-101" });
  const unprefixed = await call("GET", `/v1/links?url=${encodeURIComponent("https://steve.example.test/desk/cards/c-101")}`, reviewer);
  assert.equal(unprefixed.status, 404);
});

test("the hosted actor map comes from STANDIN_ACTORS as JSON", () => {
  assert.deepEqual(hostedActors(undefined), {});
  assert.deepEqual(hostedActors(JSON.stringify(actors)), actors);
  assert.throws(() => hostedActors('["p-reviewer"]'), /STANDIN_ACTORS/);
});

test("claims and undos survive a restart (decision 75)", async () => {
  const store = memoryStore();
  const clock = { now: start };
  const first = instance(store, clock);
  const claimed = (await first.call("POST", "/v1/cards/c-102/claim", reviewer)).body as Card;
  assert.equal(claimed.claimed_by?.person.id, "p-reviewer");
  const sent = (await first.call("POST", "/v1/cards/c-101/decisions", reviewer, decide("1", "undo-after-restart").body, "undo-after-restart")).body as Receipt;

  const second = instance(store, clock);
  assert.equal(((await second.call("GET", "/v1/cards/c-102", reviewer)).body as Card).claimed_by?.person.id, "p-reviewer");
  const { version } = (await second.call("GET", "/v1/cards/c-101", reviewer)).body as Card;
  const undone = await second.call("POST", "/v1/cards/c-101/actions", reviewer, { version, action: "undo", receipt_id: sent.id }, "undo-restart-1");
  assert.equal((undone.body as Receipt).outcome, "undone");

  const third = instance(store, clock);
  assert.equal(((await third.call("GET", "/v1/cards/c-101", reviewer)).body as Card).state, "waiting");
});

test("a weak ETag from a compressed read still matches a conditional save", async () => {
  const { strongTag } = await import("../../standin/store.ts");
  assert.equal(strongTag('W/"abc"'), '"abc"');
  assert.equal(strongTag('"abc"'), '"abc"');
});

test("the hosted desk serves every contract operation", async () => {
  const { default: channel } = await import("../../agent/channels/desk.ts");
  const { default: contract } = await import("../../contract/desk.openapi.json", { with: { type: "json" } });
  const hosted = new Set(channel.routes.map(route => `${route.method} ${route.path.replace(/^\/eve\/v1\/desk/, "").replace(/:id\b/, "{cardId}").replace(/:(\w+)/g, "{$1}")}`));
  const missing = Object.entries(contract.paths as Record<string, Record<string, unknown>>).flatMap(([path, operations]) =>
    Object.keys(operations).filter(method => method !== "parameters").map(method => `${method.toUpperCase()} ${path}`))
    .filter(operation => !hosted.has(operation));
  assert.deepEqual(missing, []);
});

// Decision 101: a reset starts over from the fixture with due times counted from the reset, and keeps role switches.
test("a reset starts the desk over: decisions are gone and due times count from now", async () => {
  const store = memoryStore();
  const clock = { now: start };
  const first = instance(store, clock);
  assert.equal((await first.call("POST", "/v1/cards/c-101/decisions", reviewer, decide("1", "before-reset").body, "before-reset")).status, 200);
  await first.call("PUT", ROLE_PATH, null, { actor: visitor, person: "p-lead" });

  clock.now = start + 2 * 86_400_000; // Two days later the fixture's due times have long passed.
  const reset = await first.call("POST", RESET_PATH, null);
  assert.equal(reset.status, 200);
  assert.equal(reset.body.started_at, new Date(clock.now).toISOString());

  const later = instance(store, clock);
  const card = (await later.call("GET", "/v1/cards/c-101", reviewer)).body as Card;
  assert.equal(card.state, "waiting");
  assert.equal(card.version, "1");
  assert.equal(card.due_at, new Date(clock.now + 40 * 60_000).toISOString());
  assert.equal((await store.load())?.log.actors[visitor], "p-lead", "role switches survive a reset");
});
