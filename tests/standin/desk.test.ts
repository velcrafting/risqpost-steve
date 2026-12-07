import assert from "node:assert/strict";
import test from "node:test";
import fixtureJson from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Card, CardSummary, CheckResult, Digest, Problem, Receipt } from "../../agent/lib/desk-types.ts";
import { createDesk, type Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { assertResponse } from "./schema.ts";

const fixture = fixtureJson as Fixture;
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const lead = "slack:TTEST:ULEAD";
const legal = "slack:TTEST:ULEGAL";
const owner = "slack:TTEST:UOWNER";
const actors = {
  [reviewer]: "p-reviewer",
  [approver]: "p-approver",
  [lead]: "p-lead",
  [legal]: "p-legal",
  [owner]: "p-owner",
};
const fakeCredential = "standin-test-credential";
const start = Date.parse("2026-12-02T14:02:00Z");
const card = (id: string) => `/v1/cards/${id}`;
const waiting = "/v1/waiting";
const digests = "/v1/digests";

function setup(options: Pick<Parameters<typeof createStandin>[0], "actors" | "now" | "publicUrl"> = { actors }) {
  const standin = createStandin({ fixture, token: fakeCredential, now: () => start, ...options });

  async function call<T>(
    method: "GET" | "POST", path: string, status: number,
    options: { actor?: string | null; credential?: string | null; key?: string; body?: unknown; raw?: string } = {},
  ): Promise<T> {
    const { actor = reviewer, credential = fakeCredential, key, body, raw } = options;
    const headers = new Headers();
    if (actor !== null) headers.set("X-Desk-Actor", actor);
    if (credential !== null) headers.set("Authorization", `Bearer ${credential}`);
    if (key) headers.set("Idempotency-Key", key);
    if (method === "POST") headers.set("Content-Type", "application/json");
    const response = await standin.handle(new Request(`http://127.0.0.1${path}`, {
      method, headers, body: raw ?? JSON.stringify(body),
    }));
    const result: unknown = await response.json();
    assert.equal(response.status, status, `Expected ${method} ${path} to return ${status}: ${JSON.stringify(result)}`);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/);
    assertResponse(method, path, status, result);
    return result as T;
  }

  return {
    call,
    async waitingFor(actor: string) {
      return (await call<{ cards: CardSummary[] }>("GET", waiting, 200, { actor })).cards;
    },
    getCard(id: string, actor = reviewer) {
      return call<Card>("GET", card(id), 200, { actor });
    },
    async activity(id: string, actor = reviewer) {
      return (await call<{ receipts: Receipt[] }>("GET", `${card(id)}/activity`, 200, { actor })).receipts;
    },
  };
}

test("missing or wrong credential and unknown actors are refused", async () => {
  const { call } = setup();
  for (const credential of [null, "wrong"]) {
    assert.equal((await call<Problem>("GET", digests, 401, { credential, actor: null })).code, "unauthorized");
  }
  for (const actor of [null, "slack:TTEST:UUNKNOWN", "malformed"]) {
    assert.equal((await call<Problem>("GET", waiting, 403, { actor })).code, "unknown_actor");
  }
});

test("a hidden card and a missing card return the same response", async () => {
  const { call, getCard } = setup();
  for (const suffix of ["", "/activity", "/checks", "/decisions", "/actions"]) {
    const method = ["", "/activity"].includes(suffix) ? "GET" : "POST";
    const missing = await call<Problem>(method, card("c-missing") + suffix, 404);
    assert.equal(missing.code, "not_found");
    for (const id of ["c-201", "c-301"]) {
      assert.deepEqual(await call(method, card(id) + suffix, 404), missing);
    }
  }
  for (const id of ["c-201", "c-301"]) {
    assert.equal((await getCard(id, owner)).id, id);
  }
});

test("waiting cards sort urgent first and due times are relative to startup", async () => {
  const { waitingFor, getCard } = setup();
  assert.deepEqual((await waitingFor(reviewer)).map(({ id, due_at, version }) => [id, due_at, version]), [
    ["c-102", "2026-12-02T14:17:00.000Z", "1"],
    ["c-101", "2026-12-02T14:42:00.000Z", "1"],
    ["c-103", "2026-12-02T17:02:00.000Z", "1"],
  ]);
  const review = await getCard("c-101");
  assert.equal(review.group, fixture.groups[1].label);
  assert.deepEqual(review.allowed, ["decide", "edit", "hold", "skip", "escalate", "claim"]);
  assert.deepEqual(review.escalation_reasons, [
    { id: "r-legal", label: "Needs a legal view" },
    { id: "r-lead", label: "Needs the team lead" },
  ]);
  assert.deepEqual((await getCard("c-101", legal)).allowed, []);
  assert.deepEqual((await getCard("c-201", owner)).allowed, ["decide", "edit", "hold", "skip", "claim"]);
});

test("digests count waiting and urgent cards once per mapped person", async () => {
  const { call } = setup({ actors: { ...actors, "slack:TTEST:UREVIEWALIAS": "p-reviewer" } });
  assert.deepEqual(await call<{ digests: Digest[] }>("GET", digests, 200, { actor: null }), {
    digests: [
      // Decision 95: with the desk's name for each person.
      { actor: reviewer, display_name: "Mara Quill", waiting: 3, urgent: 1, oldest_due_at: "2026-12-02T14:17:00.000Z" },
      { actor: owner, display_name: "Sam Reyes", waiting: 2, urgent: 0, oldest_due_at: "2026-12-02T18:02:00.000Z" },
    ],
  });
});

test("a decision waits for the first approver and only the assignee can complete it", async () => {
  const { call, getCard, waitingFor } = setup();
  const path = `${card("c-101")}/decisions`;
  const denied = await call<Problem>("POST", path, 403, {
    actor: legal, key: "legal-c101", body: { version: "1", choice_id: "a" },
  });
  assert.equal(denied.code, "refused");
  assert.match(denied.message, /reviewer/);

  const proposed = await call<Receipt>("POST", path, 200, {
    key: "review-c101", body: { version: "1", choice_id: "a" },
  });
  assert.equal(proposed.outcome, "awaiting_approval");
  // Decision 85: a person carries the chat actors the desk knows them by.
  assert.deepEqual(proposed.next, { id: "p-approver", display_name: "Ilya Brandt", actors: [approver] });
  assert.deepEqual((await waitingFor(approver)).map(({ id }) => id), ["c-101"]);
  const forwarded = await getCard("c-101", approver);
  assert.equal(forwarded.state, "awaiting_approval");
  assert.equal(forwarded.version, "2");
  assert.match(forwarded.history_note ?? "", /Mara Quill/);
  assert.deepEqual(forwarded.choices.map(({ id }) => id), ["a"]);
  assert.deepEqual((await getCard("c-101")).allowed, []);

  const completed = await call<Receipt>("POST", path, 200, {
    actor: approver, key: "approve-c101", body: { version: "2", choice_id: "a" },
  });
  assert.equal(completed.outcome, "done");
  assert.equal(completed.next, null);
  assert.deepEqual(await waitingFor(approver), []);
  assert.equal((await getCard("c-101")).state, "done");
  assert.equal((await call<Problem>("POST", path, 403, {
    key: "review-again", body: { version: "3", choice_id: "a" },
  })).code, "refused");
});

test("an assigned decider can finish a card whose group needs no second approval", async () => {
  const { call, getCard, waitingFor } = setup();
  const reply = await call<Receipt>("POST", `${card("c-201")}/decisions`, 200, {
    actor: owner, key: "owner-c201", body: { version: "1", choice_id: "a" },
  });
  assert.equal(reply.outcome, "done");
  assert.equal((await getCard("c-201", owner)).state, "done");
  assert.deepEqual((await waitingFor(owner)).map(({ id }) => id), ["c-301"]);
});

test("edit checks return every result, failed edits record nothing, and passing wording reaches the approver", async () => {
  const { call, activity, getCard } = setup();
  const checksPath = `${card("c-101")}/checks`;
  const decidePath = `${card("c-101")}/decisions`;
  const text = "WE PROMISE " + "x".repeat(281);
  const check = await call<CheckResult>("POST", checksPath, 200, { body: { text } });
  assert.equal(check.ok, false);
  assert.deepEqual(check.checks, [
    { id: "length", passed: false, message: "The reply is longer than 280 characters." },
    { id: "no-promise", passed: false, message: "The reply makes a promise the brand's rules don't allow." },
    { id: "no-dm-ask", passed: true, message: "This check passed." },
  ]);
  const failed = await call<Problem>("POST", decidePath, 422, {
    key: "edit-c101", body: { version: "1", text },
  });
  assert.equal(failed.code, "checks_failed");
  assert.deepEqual(failed.checks, check.checks);
  assert.deepEqual(await activity("c-101"), []);
  assert.equal((await getCard("c-101")).version, "1");

  const passing = "Thanks for your patience. We will look into it.";
  const ok = await call<CheckResult>("POST", checksPath, 200, { body: { text: passing } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.checks.map(({ passed }) => passed), [true, true, true]);
  const edited = await call<Receipt>("POST", decidePath, 200, {
    key: "edit-c101", body: { version: "1", text: passing },
  });
  assert.equal(edited.outcome, "awaiting_approval");
  assert.deepEqual((await getCard("c-101", approver)).choices.map(({ text }) => text), [passing]);
  assert.deepEqual(await activity("c-101"), [edited]);
});

test("escalation validates its reason, grants limited actions, and activity preserves both receipts in order", async () => {
  let time = start;
  const { call, getCard, activity, waitingFor } = setup({ actors, now: () => time });
  const path = `${card("c-102")}/actions`;
  for (const reason_id of [undefined, "r-missing"]) {
    const invalid = await call<Problem>("POST", path, 422, {
      key: "escalate-c102", body: { version: "1", action: "escalate", reason_id },
    });
    assert.equal(invalid.code, "invalid_reason");
  }
  const escalated = await call<Receipt>("POST", path, 200, {
    key: "escalate-c102", body: { version: "1", action: "escalate", reason_id: "r-legal" },
  });
  assert.equal(escalated.outcome, "escalated");
  assert.deepEqual(escalated.next, { id: "p-legal", display_name: "Priya Nair", actors: [legal] });
  assert.deepEqual((await waitingFor(legal)).map(({ id }) => id), ["c-102"]);
  assert.deepEqual((await waitingFor(reviewer)).map(({ id }) => id), ["c-101", "c-103"]);
  const forwarded = await getCard("c-102", legal);
  assert.deepEqual(forwarded.allowed, ["decide", "hold", "skip", "claim"]);
  assert.match(forwarded.history_note ?? "", /Mara Quill.*Needs a legal view/);
  const denied = await call<Problem>("POST", `${card("c-102")}/decisions`, 403, {
    actor: legal, key: "legal-edit-c102", body: { version: "2", text: "Thanks for your patience." },
  });
  assert.equal(denied.code, "refused");

  time += 60_000;
  const decided = await call<Receipt>("POST", `${card("c-102")}/decisions`, 200, {
    actor: legal, key: "legal-c102", body: { version: "2", choice_id: "a" },
  });
  assert.equal(decided.outcome, "awaiting_approval");
  assert.equal(decided.next?.id, "p-approver");
  const receipts = await activity("c-102", legal);
  assert.deepEqual(receipts, [escalated, decided]);
  assert.deepEqual(receipts.map(({ summary }) => summary), [
    "Mara Quill escalated the card (Needs a legal view) · 14:02",
    "Priya Nair sent the decision for approval · 14:03",
  ]);
});

test("writes are versioned and an idempotent retry never records a second receipt", async () => {
  const { call, activity, getCard } = setup();
  const path = `${card("c-101")}/decisions`;
  const key = "review-c101";
  const first = await call<Receipt>("POST", path, 200, { key, body: { version: "1", choice_id: "a" } });
  assert.deepEqual(await call<Receipt>("POST", path, 200, { key, body: { choice_id: "a", version: "1" } }), first);
  assert.equal((await call<Problem>("POST", path, 422, {
    key, body: { version: "1", choice_id: "b" },
  })).code, "invalid_request");
  assert.equal((await call<Problem>("POST", path, 422, {
    actor: legal, key, body: { version: "1", choice_id: "a" },
  })).code, "invalid_request");
  assert.equal((await call<Problem>("POST", path, 409, {
    actor: approver, key: "approve-c101", body: { version: "1", choice_id: "a" },
  })).code, "stale");
  assert.equal((await getCard("c-101")).version, "2");
  assert.deepEqual(await activity("c-101"), [first]);
});

test("invalid request shapes and keys record nothing", async () => {
  const { call, activity } = setup();
  const path = `${card("c-101")}/decisions`;
  const valid = { version: "1", choice_id: "a" };
  for (const body of [
    { ...valid, text: "Both" }, { ...valid, extra: true }, { version: "1" },
    { version: 1, choice_id: "a" }, { version: "1", text: "" }, { ...valid, choice_id: "missing" },
  ]) {
    assert.equal((await call<Problem>("POST", path, 422, { key: "review-c101", body })).code, "invalid_request");
  }
  for (const key of [undefined, "short", "x".repeat(201)]) {
    assert.equal((await call<Problem>("POST", path, 422, { key, body: valid })).code, "invalid_request");
  }
  assert.equal((await call<Problem>("POST", `${card("c-101")}/checks`, 422, { raw: "{" })).code, "invalid_request");
  assert.deepEqual(await activity("c-101"), []);
});

test("holding and skipping leave the waiting list and a new desk resets fixture state", async () => {
  const { call, getCard, waitingFor } = setup();
  // This desk asks for a note on a hold and a listed reason on a skip (decision 83).
  for (const [id, action, state, outcome, why] of [
    ["c-101", "hold", "held", "held", { note: "Waiting on the customer." }],
    ["c-103", "skip", "done", "skipped", { reason_id: "s-handled" }],
  ] as const) {
    const receipt = await call<Receipt>("POST", `${card(id)}/actions`, 200, {
      key: `${action}-${id}`, body: { version: "1", action, ...why },
    });
    assert.equal(receipt.outcome, outcome);
    const updated = await getCard(id);
    assert.equal(updated.state, state);
    assert.equal(updated.version, "2");
    assert.deepEqual(updated.allowed, []);
  }
  assert.deepEqual((await waitingFor(reviewer)).map(({ id }) => id), ["c-102"]);

  const restarted = setup();
  assert.deepEqual((await restarted.waitingFor(reviewer)).map(({ id }) => id), ["c-102", "c-101", "c-103"]);
  assert.equal((await restarted.getCard("c-101")).version, "1");
  assert.deepEqual(await restarted.activity("c-101"), []);
});

test("actor remapping keeps desk state and does not replay the earlier person's write", async () => {
  let mapping = { [reviewer]: "p-reviewer" };
  const { call, getCard } = setup({ actors: () => mapping });
  const path = `${card("c-101")}/decisions`;
  const key = "review-c101";
  const body = { version: "1", choice_id: "a" };
  await call<Receipt>("POST", path, 200, { key, body });
  mapping = { [reviewer]: "p-approver" };
  assert.equal((await getCard("c-101")).state, "awaiting_approval");
  assert.equal((await call<Problem>("POST", path, 422, { key, body })).code, "invalid_request");
  assert.equal((await call<Receipt>("POST", path, 200, {
    key: "approve-c101", body: { ...body, version: "2" },
  })).actor.id, "p-approver");
});

test("recent receipts cover only cards the person can see, oldest first, and need a valid time", async () => {
  const { call } = setup();
  const since = "2026-12-01T00:00:00Z";
  const receipts = (actor: string) =>
    call<{ receipts: Receipt[] }>("GET", `/v1/receipts?since=${encodeURIComponent(since)}`, 200, { actor });
  assert.deepEqual((await receipts(reviewer)).receipts, []);
  await call<Receipt>("POST", `${card("c-103")}/actions`, 200, { key: "hold-103", body: { version: "1", action: "hold", note: "Waiting on the customer." } });
  await call<Receipt>("POST", `${card("c-201")}/decisions`, 200, {
    actor: owner, key: "owner-c201", body: { version: "1", choice_id: "a" },
  });
  // The reviewer sees the hold on their card, never the owner's decision on a card hidden from them.
  assert.deepEqual((await receipts(reviewer)).receipts.map(({ card_id, outcome }) => [card_id, outcome]), [["c-103", "held"]]);
  // The owner sees every card, so both.
  assert.deepEqual((await receipts(owner)).receipts.map(({ card_id }) => card_id), ["c-103", "c-201"]);
  const later = await call<{ receipts: Receipt[] }>("GET", `/v1/receipts?since=${encodeURIComponent("2026-12-03T00:00:00Z")}`, 200);
  assert.deepEqual(later.receipts, []);
  for (const bad of ["", "?since=yesterday"]) {
    assert.equal((await call<Problem>("GET", `/v1/receipts${bad}`, 422)).code, "invalid_request");
  }
});

test("a card link resolves only for someone who can see the card; a hidden card looks missing", async () => {
  const publicUrl = "https://desk.example.test";
  const { call, getCard } = setup({ actors, publicUrl });
  const link = (await getCard("c-101")).link;
  assert.equal(link, `${publicUrl}/desk/cards/c-101`);
  const resolve = (url: string, status: number, actor = reviewer) =>
    call<{ card_id: string } & Problem>("GET", `/v1/links?url=${encodeURIComponent(url)}`, status, { actor });
  assert.deepEqual(await resolve(link!, 200), { card_id: "c-101" });
  const missing = await resolve(`${publicUrl}/desk/cards/c-missing`, 404);
  assert.deepEqual(await resolve(`${publicUrl}/desk/cards/c-201`, 404), missing);
  assert.deepEqual(await resolve("https://elsewhere.example.test/desk/cards/c-101", 404), missing);
  assert.equal((await getCard("c-101", owner)).id, "c-101");
  // Without a public address, cards carry no link.
  assert.equal((await setup().getCard("c-101")).link, undefined);
});

test("the card page a link opens shows no card data", async () => {
  const standin = createStandin({ fixture, token: fakeCredential, now: () => start, actors, publicUrl: "https://desk.example.test" });
  const response = await standin.handle(new Request("http://127.0.0.1/desk/cards/c-101"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
  const html = await response.text();
  assert.match(html, /This decision lives in Slack/);
  for (const text of fixture.cards.flatMap(({ title, item }) => [title, item.text])) assert.ok(!html.includes(text), text);
});

test("the plain desk rules enforce the length limit without HTTP", () => {
  const desk = createDesk(fixture, () => start);
  const person = desk.identify(reviewer, actors);
  assert.equal(desk.checkEdit(person, "c-101", { text: "🙂".repeat(280) }).ok, true);
  assert.equal(desk.checkEdit(person, "c-101", { text: "🙂".repeat(281) }).checks[0].passed, false);
  assert.deepEqual(desk.listActivity(person, "c-101"), []);
});
