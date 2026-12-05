/**
 * Decision 75: the desk's four additions, as the stand-in keeps them:
 * a card on hold, decline, claim and release, and undo. Decision 83 adds
 * a person's reason for hold, skip and decline, claim keys and versions,
 * and no Undo where the desk has no undo window.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fixtureJson from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Card, CardSummary, Digest, Problem, Receipt } from "../../agent/lib/desk-types.ts";
import { CLAIM_MINUTES, UNDO_MINUTES, type Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { assertResponse } from "./schema.ts";

const fixture = fixtureJson as Fixture;
const reviewer = "slack:TTEST:UREVIEW";
const approver = "slack:TTEST:UAPPROVE";
const lead = "slack:TTEST:ULEAD";
const actors = { [reviewer]: "p-reviewer", [approver]: "p-approver", [lead]: "p-lead" };
const credential = "standin-test-credential";
const start = Date.parse("2026-12-02T14:02:00Z");
const minute = 60_000;

function setup() {
  const clock = { now: start };
  const standin = createStandin({ fixture, actors, token: credential, now: () => clock.now });
  async function call<T>(method: "GET" | "POST", path: string, status: number, actor: string, body?: unknown, key?: string) {
    const headers = new Headers({ Authorization: `Bearer ${credential}`, "X-Desk-Actor": actor });
    if (key) headers.set("Idempotency-Key", key);
    if (method === "POST") headers.set("Content-Type", "application/json");
    const response = await standin.handle(new Request(`http://127.0.0.1${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    const result: unknown = await response.json();
    assert.equal(response.status, status, `Expected ${method} ${path} to return ${status}: ${JSON.stringify(result)}`);
    assertResponse(method, path, status, result);
    return result as T;
  }
  const getCard = (id: string, actor: string) => call<Card>("GET", `/v1/cards/${id}`, 200, actor);
  const act = (id: string, actor: string, body: unknown, key: string, status = 200) =>
    call<Receipt & Problem>("POST", `/v1/cards/${id}/actions`, status, actor, body, key);
  const decide = (id: string, actor: string, version: string, key: string, status = 200) =>
    call<Receipt & Problem>("POST", `/v1/cards/${id}/decisions`, status, actor, { version, choice_id: "a" }, key);
  return { clock, call, getCard, act, decide };
}

test("a card on hold shows its reason, offers nothing, and earns no digest", async () => {
  const { call, getCard, decide } = setup();
  const held = await getCard("c-104", lead);
  assert.match(held.held_reason ?? "", /^Legal hold/);
  assert.deepEqual(held.allowed, []);
  const listed = (await call<{ cards: CardSummary[] }>("GET", "/v1/waiting", 200, lead)).cards;
  assert.deepEqual(listed.map(({ id, held_reason }) => [id, Boolean(held_reason)]), [["c-104", true]]);
  const { digests } = await call<{ digests: Digest[] }>("GET", "/v1/digests", 200, lead);
  assert.equal(digests.some(({ actor }) => actor === lead), false);
  const refused = await decide("c-104", lead, held.version, "held-decide-1", 403);
  assert.match(refused.message, /^Nobody can act on this card now: Legal hold/);
});

test("the second approver declines: the card goes back to its sender with the drafted choices", async () => {
  const { getCard, act, decide } = setup();
  const sent = await decide("c-101", reviewer, "1", "send-c101-1");
  assert.equal(sent.outcome, "awaiting_approval");
  // Only the approver may decline, and only while it awaits approval.
  assert.equal((await getCard("c-101", approver)).allowed.includes("decline"), true);
  const early = await act("c-102", reviewer, { version: "1", action: "decline", reason_id: "d-tone" }, "decline-early-1", 403);
  assert.equal(early.code, "refused");

  // Decision 83: a decline names one of the card's reasons, never one of its own.
  assert.deepEqual((await getCard("c-101", approver)).decline_reasons?.map(({ id }) => id), ["d-tone", "d-facts"]);
  const unlisted = await act("c-101", approver, { version: "2", action: "decline", reason_id: "d-other" }, "decline-c101-0", 422);
  assert.equal(unlisted.code, "invalid_reason");
  const missing = await act("c-101", approver, { version: "2", action: "decline" }, "decline-c101-00", 422);
  assert.equal(missing.code, "invalid_reason");

  const declined = await act("c-101", approver, { version: "2", action: "decline", reason_id: "d-tone", note: "Softer, please." }, "decline-c101-1");
  assert.equal(declined.action, "decline");
  // The desk has no undo window for a decline, so it offers none.
  assert.equal(declined.undo_until ?? null, null);
  assert.equal(declined.outcome, "declined");
  assert.equal(declined.next?.id, "p-reviewer");
  const back = await getCard("c-101", reviewer);
  assert.equal(back.state, "waiting");
  assert.equal(back.history_note, 'Ilya Brandt declined the decision (The tone is wrong). Choose again. "Softer, please."');
  assert.ok(back.choices.length > 0);
  assert.equal(back.allowed.includes("decide"), true);
  assert.equal(back.allowed.includes("decline"), false);
});

test("a claim hides the card's actions from others, lapses on its own, and a write ends it", async () => {
  const { clock, call, getCard, decide } = setup();
  const claim = (actor: string, status = 200) => call<Card & Problem>("POST", "/v1/cards/c-102/claim", status, actor);
  const release = (actor: string, status = 200) => call<Card & Problem>("POST", "/v1/cards/c-102/release", status, actor);

  const claimed = await claim(reviewer);
  assert.equal(claimed.version, "2", "a claim changes what Steve shows, so it changes the version");
  assert.equal(claimed.claimed_by?.person.id, "p-reviewer");
  assert.equal(claimed.claimed_by?.until, new Date(start + CLAIM_MINUTES * minute).toISOString());
  assert.equal(claimed.allowed.includes("release"), true);
  assert.equal(claimed.allowed.includes("claim"), false);

  const released = await release(reviewer);
  assert.equal(released.version, "3");
  assert.equal(released.claimed_by, undefined);
  assert.equal((await release(reviewer)).version, "3", "releasing a card nobody holds changes nothing");

  await claim(reviewer);
  clock.now = start + (CLAIM_MINUTES + 1) * minute;
  const lapsed = await getCard("c-102", reviewer);
  assert.equal(lapsed.claimed_by, undefined);
  assert.equal(lapsed.allowed.includes("claim"), true);

  await claim(reviewer);
  const filed = await decide("c-102", reviewer, (await getCard("c-102", reviewer)).version, "decide-c102-1");
  assert.equal(filed.outcome, "awaiting_approval");
  assert.equal((await getCard("c-102", reviewer)).claimed_by, undefined);
});

test("someone else's claim: no actions, and the desk names who holds the card until when", async () => {
  const { call, getCard, decide } = setup();
  // The reviewer sends c-101 on; the approver claims it.
  await decide("c-101", reviewer, "1", "send-c101-claim");
  const held = await call<Card>("POST", "/v1/cards/c-101/claim", 200, approver);
  // The lead also decides on this group, but the card waits on the approver.
  const refused = await call<Problem>("POST", "/v1/cards/c-101/claim", 403, lead);
  assert.equal(refused.code, "refused");
  const refusedRelease = await call<Problem>("POST", "/v1/cards/c-101/release", 403, reviewer);
  assert.equal(refusedRelease.code, "refused");
  assert.equal(held.claimed_by?.person.id, "p-approver");
  assert.equal((await getCard("c-101", approver)).allowed.includes("release"), true);
});

test("undo restores the card for its actor until the deadline, and only the last action", async () => {
  const { clock, getCard, act, decide } = setup();
  const done = await decide("c-102", reviewer, "1", "decide-c102-undo");
  assert.equal(done.undo_until, new Date(start + UNDO_MINUTES * minute).toISOString());
  // This group needs a second approval, so the card now waits on the approver.
  const after = await getCard("c-102", reviewer);
  assert.equal(after.state, "awaiting_approval");

  // Someone else can't undo it.
  const stranger = await act("c-102", lead, { version: after.version, action: "undo", receipt_id: done.id }, "undo-lead-1", 422);
  assert.equal(stranger.code, "invalid_request");

  const undone = await act("c-102", reviewer, { version: after.version, action: "undo", receipt_id: done.id }, "undo-c102-1");
  assert.equal(undone.action, "undo");
  assert.equal(undone.outcome, "undone");
  const restored = await getCard("c-102", reviewer);
  assert.equal(restored.state, "waiting");
  assert.equal(restored.allowed.includes("decide"), true);
  assert.notEqual(restored.version, after.version);
  // The same key again returns the same receipt and changes nothing.
  assert.deepEqual(await act("c-102", reviewer, { version: after.version, action: "undo", receipt_id: done.id }, "undo-c102-1"), undone);

  // Undoing twice: the undo receipt is now last, and it can't be undone.
  const twice = await act("c-102", reviewer, { version: restored.version, action: "undo", receipt_id: done.id }, "undo-c102-2", 422);
  assert.equal(twice.code, "invalid_request");

  // After the deadline the desk refuses, in its own words.
  const held = await act("c-102", reviewer, { version: restored.version, action: "hold", note: "Waiting on the customer." }, "hold-c102-1");
  clock.now = start + (UNDO_MINUTES + 1) * minute;
  const late = await act("c-102", reviewer, { version: (await getCard("c-102", reviewer)).version, action: "undo", receipt_id: held.id }, "undo-c102-3", 422);
  assert.equal(late.message, "This can no longer be undone.");
});

test("decision 83: hold, skip and decline carry the person's reason, as the card asks for it", async () => {
  const { getCard, act } = setup();
  const card = await getCard("c-103", reviewer);
  assert.deepEqual(card.skip_reasons?.map(({ id }) => id), ["s-handled", "s-no-answer"]);
  assert.equal(card.hold_note_required, true);

  // A hold here needs the person's own words; blank or too long is refused.
  assert.equal((await act("c-103", reviewer, { version: "1", action: "hold" }, "hold-0-c83", 422)).code, "invalid_request");
  assert.equal((await act("c-103", reviewer, { version: "1", action: "hold", note: "" }, "hold-00-c83", 422)).code, "invalid_request");
  assert.equal((await act("c-103", reviewer, { version: "1", action: "hold", note: "x".repeat(2001) }, "hold-000-c83", 422)).code, "invalid_request");
  // A skip names one of the listed reasons.
  assert.equal((await act("c-103", reviewer, { version: "1", action: "skip" }, "skip-0-c83", 422)).code, "invalid_reason");
  const skipped = await act("c-103", reviewer, { version: "1", action: "skip", reason_id: "s-no-answer" }, "skip-1-c83");
  assert.equal(skipped.summary, "Mara Quill skipped the card (Needs no answer) · 14:02");

});

test("decision 83: an escalation offers no Undo, a decision does", async () => {
  const { getCard, act } = setup();
  const escalated = await act("c-102", reviewer, { version: "1", action: "escalate", reason_id: "r-legal" }, "escalate-1-c83");
  assert.equal(escalated.outcome, "escalated");
  assert.equal(escalated.undo_until ?? null, null);
  assert.ok((await getCard("c-102", lead)).id);
});

test("decision 83: claim and release take an optional version and key; a repeated key changes nothing", async () => {
  const { call, getCard } = setup();
  const claim = (body: unknown, key?: string, status = 200) => call<Card & Problem>("POST", "/v1/cards/c-102/claim", status, reviewer, body, key);
  const release = (body: unknown, key?: string, status = 200) => call<Card & Problem>("POST", "/v1/cards/c-102/release", status, reviewer, body, key);

  assert.equal((await claim({ version: "9" }, "claim-stale-c83", 409)).code, "stale");
  const claimed = await claim({ version: "1" }, "claim-1-c83");
  assert.equal(claimed.version, "2");
  // The same key again returns the card as it is now, and claims nothing more.
  assert.equal((await claim({ version: "1" }, "claim-1-c83")).version, "2");
  // A key reused for something else is refused.
  assert.equal((await release({ version: "2" }, "claim-1-c83", 422)).code, "invalid_request");

  const released = await release({ version: "2" }, "release-1-c83");
  assert.equal(released.claimed_by, undefined);
  assert.equal((await release({ version: "2" }, "release-1-c83")).version, released.version);
  assert.equal((await getCard("c-102", reviewer)).version, released.version);
});
