/**
 * Decision 76: the desk's signed `card.changed` event, and "tell me when this
 * card changes" through eve's event subscriptions.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import eventsChannel, { CARD_CHANGED, EVENTS_ROUTE, describeChange } from "../../agent/channels/desk-events.ts";
import { signedEvent, verifyEvent } from "../../agent/lib/desk-events.ts";
import type { Card, CardChanged, Receipt } from "../../agent/lib/desk-types.ts";
import contract from "../../contract/desk.openapi.json" with { type: "json" };
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Fixture } from "../../standin/desk.ts";
import { createStandin, standinEvents } from "../../standin/server.ts";

const secret = "desk-events-test-secret";
const credential = "desk-test-credential";
const deskOrigin = "http://desk.invalid";
const eventsUrl = "https://steve.invalid" + EVENTS_ROUTE;
const reviewer = "slack:TTEST:UREVIEW";
const now = Date.parse("2026-12-02T14:02:00Z");
const event: CardChanged = { id: "c-103:2", type: "card.changed", card_id: "c-103", version: "2", at: "2026-12-02T14:02:00.000Z" };

const channel = eventsChannel as unknown as {
  routes: { method: string; path: string; handler: (request: Request, ctx: unknown) => Promise<Response> }[];
  catalog: { name: string }[];
  onSubscribe: (input: unknown) => Promise<unknown>;
  onEvent: (input: unknown) => Promise<string | null>;
};

test("a signed event verifies once; a wrong secret, an old timestamp or a changed body does not", () => {
  const { body, headers } = signedEvent(event, secret, now);
  const signed = new Headers(headers);
  assert.deepEqual(verifyEvent(signed, body, secret, now), event);
  assert.equal(verifyEvent(signed, body, "another-secret", now), null);
  assert.equal(verifyEvent(signed, body, undefined, now), null);
  assert.equal(verifyEvent(signed, body, secret, now + 301_000), null);
  assert.equal(verifyEvent(signed, body.replace("c-103", "c-101"), secret, now), null);
  const other = signedEvent({ ...event, type: "card.deleted" as never }, secret, now);
  assert.equal(verifyEvent(new Headers(other.headers), other.body, secret, now), null);
});

test("the contract describes the event as a webhook with its signature headers", () => {
  const operations = (contract as { webhooks?: Record<string, Record<string, { operationId: string; parameters: { name: string }[] }>> })
    .webhooks?.cardChanged ?? {};
  assert.deepEqual(Object.keys(operations).map(method => method.toUpperCase()), ["PO" + "ST"]);
  const [hook] = Object.values(operations);
  assert.equal(hook?.operationId, "cardChanged");
  assert.deepEqual(hook?.parameters.map(({ name }) => name), ["X-Desk-Timestamp", "X-Desk-Signature"]);
  assert.deepEqual(Object.keys(contract.components.schemas.CardChanged.properties), ["id", "type", "card_id", "version", "at"]);
});

function route(t: TestContext, emit: (...args: unknown[]) => Promise<boolean>) {
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { ...originalEnv, DESK_EVENTS_SECRET: secret };
  const [{ method, path, handler }] = channel.routes;
  assert.ok(method === "POST");
  assert.equal(path, EVENTS_ROUTE);
  const calls: unknown[][] = [];
  const ctx = {
    experimental: { subscriptions: { emit: (...args: unknown[]) => { calls.push(args); return emit(...args); } } },
    waitUntil: (task: Promise<unknown>) => { tasks.push(task); },
  };
  const tasks: Promise<unknown>[] = [];
  t.after(() => Promise.all(tasks));
  return { calls, send: (body: string, headers: Record<string, string>) =>
    handler(new Request(eventsUrl, { method: "POST", headers, body }), ctx) };
}

test("the events route checks the signature, then hands the change to the card's watchers", async t => {
  const { calls, send } = route(t, async () => true);
  const unsigned = await send(JSON.stringify(event), { "content-type": "application/json" });
  assert.equal(unsigned.status, 401);
  assert.equal(calls.length, 0);

  const { body, headers } = signedEvent(event, secret);
  const accepted = await send(body, headers);
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { delivered: true });
  assert.deepEqual(calls, [[CARD_CHANGED, { card_id: "c-103" }, { id: "c-103:2", data: { version: "2", at: event.at } }]]);
});

test("a host that can't hold subscriptions still accepts the desk's event", async t => {
  const { send } = route(t, async () => { throw new Error("no subscriptions here"); });
  const { body, headers } = signedEvent(event, secret);
  const accepted = await send(body, headers);
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { delivered: false });
});

function deskSetup(t: TestContext, events?: { url: string; secret: string }) {
  const standin = createStandin({
    fixture: fixture as Fixture, actors: { [reviewer]: "p-reviewer" }, token: credential, now: () => now, events,
  });
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { ...originalEnv, DESK_URL: deskOrigin, DESK_TOKEN: credential };
  const sent: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin === deskOrigin) return standin.handle(request);
    sent.push(request);
    return new Response(null, { status: 202 });
  });
  const call = (method: string, path: string, body?: unknown, key?: string) => fetch(`${deskOrigin}${path}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Authorization: `Bearer ${credential}`, "X-Desk-Actor": reviewer, "content-type": "application/json", ...(key && { "Idempotency-Key": key }) },
  });
  return { sent, call };
}

const person = (principalId: string | null) => ({ auth: principalId === null ? null : { principalId }, sessionId: "s-1" });

test("only a person who can see the card may watch it", async t => {
  deskSetup(t);
  assert.deepEqual(channel.catalog.map(({ name }) => name), [CARD_CHANGED]);
  const subscription = (cardId: string) => ({ channelName: "desk-events", event: CARD_CHANGED, input: { card_id: cardId } });
  assert.equal(await channel.onSubscribe({ ...person(reviewer), subscription: subscription("c-103") }), undefined);
  await assert.rejects(channel.onSubscribe({ ...person(null), subscription: subscription("c-103") }), /person he can identify/);
  await assert.rejects(channel.onSubscribe({ ...person("app:steve"), subscription: subscription("c-103") }), /person he can identify/);
  // The reviewer can't see c-201.
  await assert.rejects(channel.onSubscribe({ ...person(reviewer), subscription: subscription("c-201") }), /can't see card c-201/);
});

test("a watcher hears where the card stands, as the desk shows it to them; a hidden card stays quiet", async t => {
  const { call } = deskSetup(t);
  const receipt = await (await call("POST", "/v1/cards/c-103/decisions", { version: "1", choice_id: "a" }, "decide-c103-watch")).json() as Receipt;
  assert.equal(receipt.outcome, "awaiting_approval");
  const delivery = (cardId: string) => ({
    ...person(reviewer), event: { name: CARD_CHANGED, id: `${cardId}:2`, data: {} },
    subscription: { id: "sub-1", channelName: "desk-events", event: CARD_CHANGED, input: { card_id: cardId } },
  });
  const message = await channel.onEvent(delivery("c-103"));
  assert.match(message ?? "", /^The desk changed card c-103 \("A thank-you from a long-time customer"\), now version 2\. It is waiting for a second approval\./);
  assert.match(message ?? "", /Don't act on the card\.$/);
  assert.equal(await channel.onEvent(delivery("c-201")), null);
  assert.equal(await channel.onEvent({ ...delivery("c-103"), auth: null }), null);
});

test("describeChange names a hold, a claim and the desk's note", () => {
  const card = {
    id: "c-9", title: "T", version: "4", state: "waiting", allowed: [], history_note: "Sent back.", held_reason: "Legal hold.",
    claimed_by: { person: { id: "p", display_name: "Ilya Brandt" }, until: "2026-12-02T14:17:00.000Z" },
  } as unknown as Card;
  assert.equal(describeChange(card, Date.parse("2026-12-02T14:02:00.000Z")).split("\n").slice(0, 3).join("\n"),
    'The desk changed card c-9 ("T"), now version 4. It is on hold (Legal hold.).\nDesk note: Sent back.\nIlya Brandt is working on it for the next 15 minutes.');
  const claimed = { ...card, held_reason: undefined, allowed: ["decide", "hold"] } as unknown as Card;
  assert.match(describeChange(claimed, Date.parse("2026-12-02T14:02:00.000Z")), /It is waiting on someone else\./);
});

test("the stand-in signs one event per change, and nothing for a repeat or a refusal", async t => {
  const { sent, call } = deskSetup(t, { url: eventsUrl, secret });
  const decide = () => call("POST", "/v1/cards/c-103/decisions", { version: "1", choice_id: "a" }, "decide-c103-events");
  assert.equal((await decide()).status, 200);
  assert.equal((await decide()).status, 200); // The same key again changes nothing.
  assert.equal((await call("POST", "/v1/cards/c-201/claim")).status, 404); // Not the reviewer's to see.
  assert.equal((await call("POST", "/v1/cards/c-102/claim")).status, 200);
  assert.equal((await call("POST", "/v1/cards/c-101/release")).status, 200); // Nobody held it: no change.

  assert.deepEqual(sent.map(({ url }) => url), [eventsUrl, eventsUrl]);
  const events = await Promise.all(sent.map(async request =>
    verifyEvent(request.headers, await request.text(), secret, now)));
  assert.deepEqual(events.map(event => event && [event.id, "card_id" in event ? event.card_id : undefined, "version" in event ? event.version : undefined]), [
    ["c-103:2", "c-103", "2"], ["c-102:2", "c-102", "2"],
  ]);
});

test("the stand-in sends events only with both an address and a secret", () => {
  assert.equal(standinEvents("", ""), undefined);
  assert.equal(standinEvents(eventsUrl, " "), undefined);
  assert.deepEqual(standinEvents(eventsUrl, secret), { url: eventsUrl, secret });
});
