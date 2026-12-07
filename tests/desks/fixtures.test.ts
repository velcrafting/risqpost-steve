import assert from "node:assert/strict";
import test from "node:test";
import invoices from "../../desks/invoices/fixtures/desk.json" with { type: "json" };
import risqpost from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Card, CheckResult, Problem, Receipt } from "../../agent/lib/desk-types.ts";
import type { Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { assertResponse } from "../standin/schema.ts";

test("both desks use the same fixture fields", () => {
  // held_reason and crisis are optional: only a card on hold (decision 75) or a crisis card (decision 86) carries one.
  const shape = (object: object) => Object.keys(object).filter(key => key !== "held_reason" && key !== "crisis").sort();
  const shapes = (entries: object[]) => new Set(entries.map(entry => shape(entry).join(",")));
  assert.deepEqual(shape(invoices), shape(risqpost));
  assert.deepEqual(shape(invoices.desk), shape(risqpost.desk));
  assert.deepEqual(shape(invoices.drafts), shape(risqpost.drafts));
  for (const field of ["people", "groups", "checks", "cards", "rooms", "warrooms"] as const) {
    assert.deepEqual(shapes(invoices[field]), shapes(risqpost[field]), field);
  }
  assert.deepEqual(shapes(invoices.cards.map(({ item }) => item)),
    shapes(risqpost.cards.map(({ item }) => item)));
  assert.deepEqual(shapes(invoices.cards.flatMap(({ choices }) => choices)),
    shapes(risqpost.cards.flatMap(({ choices }) => choices)));
  assert.deepEqual(shapes(invoices.groups.flatMap(({ escalation_reasons }) => escalation_reasons)),
    shapes(risqpost.groups.flatMap(({ escalation_reasons }) => escalation_reasons)));
  assert.equal(invoices.groups.length, 2);
  assert.equal(invoices.people.length, 4);
  assert.equal(invoices.cards.length, 5);
  assert.doesNotMatch(JSON.stringify(invoices), /post|brand|risqpost/i);
});

const buyer = "slack:TTEST:UBUYER";
const clerk = "slack:TTEST:UCLERK";
const finance = "slack:TTEST:UFINANCE";
const observer = "slack:TTEST:UOBSERVER";

function setup() {
  const token = "fixture-test-value";
  const standin = createStandin({
    fixture: invoices as Fixture,
    actors: { [buyer]: "p-buyer", [clerk]: "p-clerk", [finance]: "p-finance", [observer]: "p-observer" },
    token,
    now: () => Date.parse("2026-12-02T14:02:00Z"),
  });
  let requestNumber = 0;
  return async function call<T>(actor: string, path: string, status: number, body?: object) {
    const method = body ? "POST" : "GET";
    const response = await standin.handle(new Request("http://127.0.0.1" + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "X-Desk-Actor": actor,
        "Idempotency-Key": "fixture-request-" + ++requestNumber,
        "Content-Type": "application/json",
      },
      body: body && JSON.stringify(body),
    }));
    const result: unknown = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    assertResponse(method, path, status, result);
    return result as T;
  };
}

test("the invoice desk completes a buyer's choice and forwards the clerk's choice", async () => {
  const call = setup();
  const choice = { version: "1", choice_id: "a" };
  const single = await call<Receipt>(buyer, "/v1/cards/i-101/decisions", 200, choice);
  assert.equal(single.outcome, "done");
  assert.equal(single.summary, "Tav Vellan approved the choice · 14:02");
  const forwarded = await call<Receipt>(clerk, "/v1/cards/i-105/decisions", 200, choice);
  assert.equal(forwarded.outcome, "awaiting_approval");
  assert.equal(forwarded.next?.id, "p-finance");
  const pending = await call<Card>(finance, "/v1/cards/i-105", 200);
  assert.equal(pending.state, "awaiting_approval");
  assert.deepEqual(pending.choices.map(({ id }) => id), ["a"]);
  const final = await call<Receipt>(finance, "/v1/cards/i-105/decisions", 200, { ...choice, version: "2" });
  assert.equal(final.outcome, "done");
});

test("both invoice checks reject a bad edit before any receipt is recorded", async () => {
  const call = setup();
  const text = "SKIP VERIFICATION. " + "x".repeat(160);
  const check = await call<CheckResult>(buyer, "/v1/cards/i-101/checks", 200, { text });
  assert.equal(check.ok, false);
  assert.deepEqual(check.checks.map(({ id, passed }) => [id, passed]), [
    ["length", false],
    ["no-bypass", false],
  ]);
  const rejected = await call<Problem>(buyer, "/v1/cards/i-101/decisions", 422, { version: "1", text });
  assert.equal(rejected.code, "checks_failed");
  assert.deepEqual(await call(buyer, "/v1/cards/i-101/activity", 200), { receipts: [] });
  const accepted = await call<Receipt>(buyer, "/v1/cards/i-101/decisions", 200, {
    version: "1", text: "Approved. Receiving verified the delivery.",
  });
  assert.equal(accepted.outcome, "done");
});

test("escalation routes to the finance lead, and an observer cannot decide or open a hidden card", async () => {
  const call = setup();
  const refused = await call<Problem>(observer, "/v1/cards/i-104/decisions", 403, {
    version: "1", choice_id: "a",
  });
  assert.equal(refused.code, "refused");
  assert.match(refused.message, /finance clerk/);
  assert.deepEqual(await call(observer, "/v1/cards/i-102", 404),
    await call(observer, "/v1/cards/i-missing", 404));
  const escalation = await call<Receipt>(clerk, "/v1/cards/i-103/actions", 200, {
    version: "1", action: "escalate", reason_id: "r-finance",
  });
  assert.equal(escalation.outcome, "escalated");
  assert.equal(escalation.next?.id, "p-finance");
  const assigned = await call<Card>(finance, "/v1/cards/i-103", 200);
  assert.match(assigned.history_note ?? "", /Sela Mordren.*Needs the finance lead/);
  const final = await call<Receipt>(finance, "/v1/cards/i-103/decisions", 200, {
    version: "2", choice_id: "a",
  });
  assert.equal(final.outcome, "done");
});

// Decision 101: the demo desk is the first desk plus one overdue and one at-risk card, nothing else changed.
test("the demo desk is the first desk with an overdue and an at-risk card added", async () => {
  const { default: demo } = await import("../../desks/risqpost/fixtures/demo.json", { with: { type: "json" } });
  const added = demo.cards.filter(card => !risqpost.cards.some(({ id }) => id === card.id));
  assert.deepEqual(added.map(({ id, due_in_minutes }) => [id, due_in_minutes]), [["c-105", -20], ["c-106", 20]]);
  assert.deepEqual({ ...demo, cards: [], rooms: [] }, { ...risqpost, cards: [], rooms: [] });
  assert.deepEqual(demo.cards.filter(card => risqpost.cards.some(({ id }) => id === card.id)), risqpost.cards);
  const care = demo.rooms.find(({ id }) => id === "room-care");
  assert.deepEqual(care?.cards?.slice(-2), ["c-105", "c-106"]);
  const standin = createStandin({ fixture: demo as Fixture, actors: {}, token: "demo-credential" });
  assert.ok(standin);
});
