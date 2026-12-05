import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test, type TestContext } from "node:test";
import { slackChannel } from "eve/channels/slack";
import { CARD_ACTIONS, handleCardAction } from "../../agent/lib/card-actions.ts";
import { startEdit } from "../../agent/lib/edit-handoff.ts";
import { decodeFormMeta, drawEditForm, EDIT_FORM, handleEditClosed, handleEditSubmission, handleEditView } from "../../agent/lib/edit-form.ts";
import type { Receipt } from "../../agent/lib/desk-types.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { createFakeSlack } from "../support/fake-slack.ts";
import { signSlackAction } from "../support/sign-slack.ts";

const deskOrigin = "http://desk.invalid";
const credential = "desk-test-credential";
const signingSecret = "slack-test-signature";
const reviewer = "slack:TTEST:UREVIEW";
const cardTs = "1796220120.000002";
const threadTs = "1796220120.000001";

function setup(t: TestContext, env: Record<string, string> = {}) {
  const standin = createStandin({
    fixture: fixture as Fixture, actors: { [reviewer]: "p-reviewer" }, token: credential,
    now: () => Date.parse("2026-12-02T14:02:00Z"),
  });
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { DESK_URL: deskOrigin, DESK_TOKEN: credential, SLACK_SIGNING_SECRET: signingSecret, ...env };
  const forwarded: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin === deskOrigin) return standin.handle(request);
    forwarded.push(request);
    return new Response(null, { status: 200 });
  });
  const slackCalls: { method: string; body: Record<string, unknown> }[] = [];
  const request = async (method: string, body: unknown) => {
    slackCalls.push({ method, body: body as Record<string, unknown> });
    return { ok: true, channel: { id: "DTEST" } };
  };
  async function activity(cardId: string): Promise<Receipt[]> {
    const response = await standin.handle(new Request(`${deskOrigin}/v1/cards/${cardId}/activity`, {
      headers: { Authorization: `Bearer ${credential}`, "X-Desk-Actor": reviewer },
    }));
    return (await response.json()).receipts;
  }
  return { forwarded, slackCalls, request, activity };
}

const meta = { cardId: "c-103", version: "1", channelId: "DTEST", messageTs: cardTs, threadTs };

function submission(text: string, privateMetadata = drawEditForm(fixture.cards[2] as never, meta).private_metadata) {
  return {
    type: "view_submission",
    user: { id: "UREVIEW", team_id: "TTEST" },
    view: {
      callback_id: EDIT_FORM.callbackId,
      private_metadata: privateMetadata,
      state: { values: { [EDIT_FORM.blockId]: { [EDIT_FORM.actionId]: { value: text } } } },
    },
  };
}

test("the Edit form starts from the first drafted answer and carries the card message", () => {
  const card = { title: "A thank-you", item: { text: "Five years." }, choices: [{ id: "a", text: "Thank you." }, { id: "b", text: "Other." }] };
  const view = drawEditForm(card as never, { ...meta, digestTs: "1796220119.000009" });
  assert.equal(view.callback_id, EDIT_FORM.callbackId);
  assert.ok(view.title.text.length <= 24 && view.submit.text.length <= 24);
  const input = view.blocks.find(block => block.type === "input") as { element: { initial_value?: string } };
  assert.equal(input.element.initial_value, "Thank you.");
  assert.deepEqual(decodeFormMeta(view.private_metadata), { ...meta, digestTs: "1796220119.000009" });
  // The form only redraws a card in a DM.
  assert.equal(decodeFormMeta(JSON.stringify({ c: "c-1", v: "1", ch: "C123", m: cardTs, t: threadTs })), null);
  assert.equal(decodeFormMeta("not json"), null);
});

test("a failed check stays in the form, in the desk's words, and nothing is filed", async t => {
  const { activity, request } = setup(t);
  const tasks: Promise<unknown>[] = [];
  const answer = await handleEditSubmission(submission("We guarantee a refund."), { waitUntil: task => tasks.push(task), request });
  assert.deepEqual(answer, {
    action: "errors",
    // The fixture desk's own message for its no-promise check.
    errors: { [EDIT_FORM.blockId]: fixture.checks[1].message },
  });
  assert.equal(tasks.length, 0);
  assert.deepEqual(await activity("c-103"), []);
  const empty = await handleEditSubmission(submission("   "), { waitUntil: task => tasks.push(task), request });
  assert.deepEqual(empty, { action: "errors", errors: { [EDIT_FORM.blockId]: "Write the wording first." } });
});

test("wording that passes is filed with the person's text, and the card settles in its DM", async t => {
  const { activity, request, slackCalls } = setup(t);
  const tasks: Promise<unknown>[] = [];
  const text = "Thank you for five years with us.";
  const answer = await handleEditSubmission(submission(text), { waitUntil: task => tasks.push(task), request });
  assert.deepEqual(answer, { action: "clear" });
  await Promise.all(tasks);
  const receipts = await activity("c-103");
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].actor.id, "p-reviewer");
  assert.deepEqual(slackCalls.slice(0, 2).map(({ method, body }) => [method, body.channel, body.ts ?? body.thread_ts]), [
    ["chat.update", "DTEST", cardTs],
    ["chat.postMessage", "DTEST", threadTs],
  ]);
  // Edited wording needs a second approval on this desk, so the card says who has it now.
  assert.match(String(slackCalls[0].body.text), /^📨 Your wording, approved by you · sent for a second approval · now with /);
  // A stale form is refused in the form, not filed twice.
  const again = await handleEditSubmission(submission("Another wording."), { waitUntil: task => tasks.push(task), request });
  assert.equal(again.action, "errors");
  assert.equal((await activity("c-103")).length, 1);
});

test("Edit in a DM opens Steve's form; where it can't open, the conversation lane takes it", async t => {
  setup(t);
  const fake = createFakeSlack();
  const sent: unknown[] = [];
  const channel = slackChannel({
    credentials: { botToken: "slack-test-credential", signingSecret },
    api: { apiBaseUrl: "https://slack.invalid/api/", fetch: fake.fetch },
    async onInteraction(action, ctx) {
      await handleCardAction(action, ctx, startEdit);
    },
  });
  const route = channel.routes.find(route => route.transport !== "websocket" && route.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  const click = async (triggerId?: string) => {
    const pending: Promise<unknown>[] = [];
    await route.handler(signSlackAction(signingSecret, {
      actionId: CARD_ACTIONS.edit, value: JSON.stringify({ cardId: "c-103", version: "1" }),
      messageTs: cardTs, threadTs, triggerId,
    }), {
      from: () => ({ send(message: unknown) { sent.push(message); return Promise.resolve({ sessionId: "s" }); } }),
      waitUntil: (task: Promise<unknown>) => pending.push(task), params: {}, requestIp: null,
    } as never);
    await Promise.all(pending);
  };
  await click("trigger-1");
  // Decision 75: opening the form claims the card; the form carries the claimed version,
  // and the card redraws to say who is working on it.
  assert.deepEqual(fake.calls.map(call => call.method), ["views.open", "chat.update"]);
  const view = JSON.parse(String(fake.calls[0].body.view));
  assert.equal(view.callback_id, EDIT_FORM.callbackId);
  assert.equal(view.notify_on_close, true);
  assert.deepEqual(decodeFormMeta(view.private_metadata), { ...meta, version: "2" });
  assert.match(JSON.stringify(fake.calls[1].body), /You're working on this until/);
  assert.deepEqual(sent, []);
  // Without a trigger the form can't open; the conversation lane takes the edit.
  await click();
  assert.equal(sent.length, 1);
});

/** A signed Slack view payload, as Slack sends it to eve's route. */
function signedView(payload: unknown) {
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "v0=" + createHmac("sha256", signingSecret).update(`v0:${timestamp}:${body}`).digest("hex");
  return new Request("https://agent.invalid/eve/v1/slack", {
    method: "POST", body,
    headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp, "x-slack-signature": signature },
  });
}

test("decision 77: eve hands the form to onView, and Slack gets the desk's answer", async t => {
  const { activity } = setup(t);
  const fake = createFakeSlack();
  const channel = slackChannel({
    credentials: { botToken: "slack-test-credential", signingSecret },
    api: { apiBaseUrl: "https://slack.invalid/api/", fetch: fake.fetch },
    onView: handleEditView,
  });
  const route = channel.routes.find(route => route.transport !== "websocket" && route.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (task: Promise<unknown>) => pending.push(task), params: {}, requestIp: null } as never;
  const deliver = async (payload: unknown) => {
    const response = await route.handler(signedView({ team: { id: "TTEST" }, ...payload as object }), ctx);
    await Promise.all(pending);
    return response;
  };

  const refused = await deliver(submission("We guarantee a refund."));
  assert.equal(refused.status, 200);
  assert.deepEqual(await refused.json(), {
    response_action: "errors", errors: { [EDIT_FORM.blockId]: fixture.checks[1].message },
  });
  assert.deepEqual(await activity("c-103"), []);

  const filed = await deliver(submission("Thank you for five years with us."));
  assert.equal(filed.status, 200);
  assert.equal((await activity("c-103")).length, 1);
  assert.equal(fake.calls[0]?.method, "chat.update");

  // Another app view is not Steve's: nothing is filed.
  const other = submission("Thank you.");
  await deliver({ ...other, view: { ...other.view, callback_id: "someone.else" } });
  assert.equal((await activity("c-103")).length, 1);
});

test("decision 75: cancelling the form releases the claim and redraws the card", async t => {
  const { slackCalls, request } = setup(t);
  const desk = (path: string) => fetch(`${deskOrigin}${path}`, {
    method: "POST", headers: { Authorization: `Bearer ${credential}`, "X-Desk-Actor": reviewer },
  }).then(response => response.json());
  const claimed = await desk("/v1/cards/c-103/claim");
  assert.equal(claimed.claimed_by.person.id, "p-reviewer");

  const closed = {
    type: "view_closed",
    user: { id: "UREVIEW", team_id: "TTEST" },
    view: { callback_id: EDIT_FORM.callbackId, private_metadata: drawEditForm(fixture.cards[2] as never, { ...meta, version: claimed.version }).private_metadata },
  };
  const tasks: Promise<unknown>[] = [];
  handleEditClosed(closed, { waitUntil: task => tasks.push(task), request });
  await Promise.all(tasks);

  const card = await fetch(`${deskOrigin}/v1/cards/c-103`, {
    headers: { Authorization: `Bearer ${credential}`, "X-Desk-Actor": reviewer },
  }).then(response => response.json());
  assert.equal(card.claimed_by, undefined);
  assert.deepEqual(slackCalls.map(call => [call.method, call.body.ts]), [["chat.update", cardTs]]);
});
