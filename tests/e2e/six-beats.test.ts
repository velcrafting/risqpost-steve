import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CARD_ACTIONS, encodeMoreRef } from "../../agent/lib/card-actions.ts";
import { desk, DeskProblem } from "../../agent/lib/desk-client.ts";
import { sendDigests } from "../../agent/lib/digest.ts";
import socialFixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import billingFixture from "../../desks/invoices/fixtures/desk.json" with { type: "json" };
import type { Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { createFakeSlack, type SlackControl, type SlackMessageCall } from "../support/fake-slack.ts";
import { signSlackAction } from "../support/sign-slack.ts";
import { blockLines } from "../support/blocks.ts";

const now = new Date("2026-12-02T14:02:00Z");
const deskOrigin = "http://desk.invalid";
const deskCredential = "fixture-desk-credential";
const signingSecret = "fixture-signature";
const slackCredential = "fixture-slack-credential";
const actor = (user: string) => "slack:TTEST:" + user;
const timestamp = (index: number) => Math.floor(now.getTime() / 1000) + "." + String(index + 1).padStart(6, "0");

function setup(t: TestContext, fixture: Fixture, people: Record<string, string>) {
  t.mock.timers.enable({ apis: ["Date"], now });
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = {
    DESK_URL: deskOrigin, DESK_TOKEN: deskCredential,
    SLACK_BOT_TOKEN: slackCredential, SLACK_SIGNING_SECRET: signingSecret,
  };
  const standin = createStandin({
    fixture, token: deskCredential, now: () => now.getTime(),
    actors: Object.fromEntries(Object.entries(people).map(([user, person]) => [actor(user), person])),
  });

  const fake = createFakeSlack((method, body): Record<string, unknown> & { ok: boolean } => {
    switch (method) {
      case "conversations.open":
        assert.equal(typeof body.users, "string");
        assert.ok(Object.hasOwn(people, String(body.users)));
        return { ok: true, channel: { id: "D" + body.users, is_im: true } };
      case "chat.postMessage":
        return { ok: true, ts: timestamp(fake.calls.length - 1) };
      case "chat.update":
      case "chat.postEphemeral":
        return { ok: true };
      default:
        return assert.fail("Unexpected Slack API method: " + method);
    }
  });

  const writes: { actor: string | null; path: string; body: unknown }[] = [];
  const fetchStub: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === deskOrigin) {
      if (request.method === "POST") {
        writes.push({ actor: request.headers.get("X-Desk-Actor"), path: url.pathname, body: await request.clone().json() });
      }
      return standin.handle(request);
    }
    assert.equal(url.origin, "https://slack.com");
    assert.equal(request.headers.get("Authorization"), "Bearer " + slackCredential);
    return fake.fetch(new Request("https://slack.invalid" + url.pathname, request));
  };
  t.mock.method(globalThis, "fetch", fetchStub);

  const turns: { address: string; message: unknown; options: unknown }[] = [];
  const unexpectedSessionCalls: string[] = [];
  t.after(() => assert.deepEqual(unexpectedSessionCalls, []));
  const unavailable = (): never => {
    unexpectedSessionCalls.push("Unexpected session operation");
    return assert.fail(unexpectedSessionCalls[0]);
  };

  async function startChannel(instance: string) {
    // Import the production channel afresh while keeping the same desk and Slack transports.
    const url = new URL("../../agent/channels/slack.ts", import.meta.url);
    url.searchParams.set("instance", instance);
    const { default: channel } = await import(url.href) as typeof import("../../agent/channels/slack.ts");
    const route = channel.routes.find(route => route.transport !== "websocket" && route.method === "POST");
    assert.ok(route && route.transport !== "websocket");
    return async (click: Parameters<typeof signSlackAction>[1], secret = signingSecret) => {
      const pending: Promise<unknown>[] = [];
      const result = await route.handler(signSlackAction(secret, click), {
        from: address => ({
          send(message, options) {
            turns.push({ address, message, options });
            return Promise.resolve({ sessionId: "fixture-session" } as Awaited<ReturnType<typeof this.send>>);
          },
          create: unavailable, respond: unavailable, cancel: unavailable,
          clear: unavailable, compact: unavailable, end: unavailable,
        }),
        resolveSession: unavailable, attachSession: unavailable, to: unavailable,
        params: {}, experimental: { subscriptions: { emit: unavailable } },
        waitUntil: task => pending.push(task), requestIp: null,
        describe: unavailable, listSkillFiles: unavailable, readSkill: unavailable, invokeTool: unavailable,
      });
      await Promise.all(pending);
      return result.status;
    };
  }

  function messagesSince(index: number, user: string) {
    return fake.calls.map(({ method, body }, index) => ({ method, body, ts: timestamp(index) }))
      .slice(index).filter(({ method, body }) =>
        method === "chat.postMessage" && body.channel === "D" + user && !body.thread_ts);
  }
  return { calls: fake.calls, writes, turns, startChannel, messagesSince, sendDigests: () => sendDigests(now) };
}

type Message = { body: SlackMessageCall; ts: string };

function sections({ body }: Message) {
  for (const block of body.blocks ?? []) if (block.type === "section") assert.equal(block.text?.type, "plain_text");
  return blockLines(body.blocks);
}

/** A native card block, if the message is one. */
function isNative({ body }: Message) {
  return body.blocks?.some(block => block.type === "card") ?? false;
}

/** Controls in actions rows and beside sections (accessories). */
function interactive(body: SlackMessageCall): SlackControl[] {
  return body.blocks?.flatMap(block => [
    ...(block.type === "actions" ? block.elements ?? [] : []),
    ...(block.type === "card" ? (block as { actions?: SlackControl[] }).actions ?? [] : []),
    ...(block.accessory ? [block.accessory as SlackControl] : []),
  ]) ?? [];
}

function control(message: Message, kind: keyof typeof CARD_ACTIONS, fields: Record<string, string>) {
  const actionId = CARD_ACTIONS[kind];
  for (const action of interactive(message.body)) {
    // Open buttons under the digest table carry their row number: "steve.card.open.2".
    if (action.action_id !== actionId && !action.action_id.startsWith(actionId + ".")) continue;
    const values = action.options?.map(option => option.value) ?? [action.value];
    for (const value of values) {
      if (!value) continue;
      const ref = JSON.parse(value);
      if (Object.entries(fields).every(([key, expected]) => ref[key] === expected)) {
        assert.equal(typeof message.body.channel, "string");
        return {
          actionId: action.action_id, channelId: message.body.channel, messageTs: message.ts,
          ...(action.options ? { selectedOptionValue: value } : { value }),
        };
      }
    }
  }
  return assert.fail("Missing " + kind + " control for " + JSON.stringify(fields));
}

const scenarios: {
  title: string;
  fixture: Fixture;
  people: Record<string, string>;
  first: string;
  next: string;
  choice: string;
  escalation: string;
  reason: string;
  minutes: number;
  routedOutcome: "awaiting_approval" | "done";
  edit?: { cardId: string; restrictedCard: string; approver: string; owner: string };
}[] = [
  {
    title: "six beats on risqpost",
    fixture: socialFixture as Fixture,
    people: { UREVIEW: "p-reviewer", UOWNER: "p-owner", UAPPROVE: "p-approver", ULEGAL: "p-legal" },
    first: "UREVIEW", next: "ULEGAL", choice: "c-103", escalation: "c-102", reason: "r-legal",
    minutes: 15, routedOutcome: "awaiting_approval",
    edit: { cardId: "c-101", restrictedCard: "c-201", approver: "UAPPROVE", owner: "UOWNER" },
  },
  {
    title: "digest, choice, restart and receipts on invoices",
    fixture: billingFixture as Fixture,
    people: { UREVIEW: "p-clerk", ULEGAL: "p-finance", UBUYER: "p-buyer" },
    first: "UREVIEW", next: "ULEGAL", choice: "i-105", escalation: "i-103", reason: "r-finance",
    minutes: 12, routedOutcome: "done",
  },
];

for (const scenario of scenarios) {
  test(scenario.title, async t => {
    const { fixture, people, first, next, choice, escalation, reason, minutes, edit } = scenario;
    const h = setup(t, fixture, people);
    let click = await h.startChannel(scenario.title + "-before");
    const activity = async (cardId: string) => (await desk.listActivity(actor(first), cardId)).receipts;
    const person = (user: string) => {
      const id = people[user];
      const record = fixture.people.find(person => person.id === id);
      assert.ok(record);
      return { id, display_name: record.display_name };
    };

    async function open(digest: Message, cardId: string, userId: string, version: string) {
      const index = h.calls.length;
      assert.equal(await click({ ...control(digest, "open", { cardId, version }), userId }), 200);
      const messages = h.messagesSince(index, userId);
      assert.equal(messages.length, 1);
      return messages[0];
    }

    // 1. The first recipient sees one digest with the fixture's waiting count and deadline.
    assert.deepEqual(await h.sendDigests(), { sent: 2, failed: 0, deskUnavailable: false });
    const messages = h.messagesSince(0, first);
    assert.equal(messages.length, 1);
    const [digest] = messages;
    const oldest = new Date(now.getTime() + minutes * 60_000).toISOString().slice(11, 16);
    assert.equal(digest.body.text, "3 waiting for you\n1 urgent\nThe oldest is due 2 Dec, " + oldest + " UTC");

    // 2. Open and approve the fixture's drafted choice through the controls Slack received.
    const choiceMessage = await open(digest, choice, first, "1");
    const original = fixture.cards.find(card => card.id === choice);
    assert.ok(original);
    // A one-choice card is Slack's native card, with the item as an mrkdwn quote; the fixture text has no
    // characters that need escaping. Otherwise the rich-text layout shows it literally.
    const native = isNative(choiceMessage);
    const author = original.item.author ? (native ? "\n— _" + original.item.author + "_" : "\n— " + original.item.author) : "";
    for (const text of [(native ? "> " : "") + original.item.text + author,
      original.choices.map((choice, index) => index + 1 + ". " + choice.text).join("\n")]) {
      assert.ok(sections(choiceMessage)?.includes(text));
    }
    const approvalClick = {
      ...control(choiceMessage, "decide", { cardId: choice, version: "1", choiceId: "a" }), userId: first,
    };
    const initialSlackCalls = h.calls.length;
    assert.equal(await click(approvalClick, "wrong-fixture-signature"), 401);
    assert.equal(h.calls.length, initialSlackCalls);
    assert.equal(h.writes.length, 0);
    assert.equal(await click(approvalClick), 200);

    // 3. Start a turn at the thread root, then stand in for eve's approved tool result.
    if (edit) {
      const editMessage = await open(digest, edit.cardId, first, "1");
      const editClick = control(editMessage, "edit", { cardId: edit.cardId, version: "1" });
      const before = h.writes.length;
      assert.equal(await click({ ...editClick, userId: first }), 200);
      assert.equal(h.turns.length, 1);
      assert.equal(h.turns[0].address, editClick.channelId + ":" + editMessage.ts);
      assert.match(String(h.turns[0].message), /change the wording/);
      assert.ok(String(h.turns[0].message).includes(JSON.stringify({ cardId: edit.cardId, version: "1" })));
      assert.partialDeepStrictEqual(h.turns[0].options, {
        auth: { authenticator: "slack-webhook", principalId: actor(first), principalType: "user" },
        state: { channelId: editClick.channelId, threadTs: editMessage.ts },
      });
      assert.equal(h.writes.length, before);
      await assert.rejects(
        desk.decideCard(actor(first), edit.cardId, { version: "1", text: "We guarantee delivery tomorrow." }, "rejected-edit"),
        (error: unknown) => error instanceof DeskProblem && error.status === 422 &&
          error.problem.code === "checks_failed" && error.problem.checks?.some(({ id, passed }) =>
            id === "no-promise" && passed === false) === true,
      );
      assert.deepEqual(await activity(edit.cardId), []);
      assert.equal((await desk.getCard(actor(first), edit.cardId)).version, "1");
      const text = "Sorry for the wait. We'll check the delivery estimate.";
      const receipt = await desk.decideCard(actor(first), edit.cardId, { version: "1", text }, "checked-edit");
      assert.deepEqual(await activity(edit.cardId), [receipt]);
      assert.partialDeepStrictEqual(receipt, {
        actor: person(first), at: now.toISOString(), action: "decide", outcome: "awaiting_approval",
        summary: person(first).display_name + " sent the decision for approval · 14:02",
      });
      const forwarded = await desk.getCard(actor(edit.approver), edit.cardId);
      assert.deepEqual(forwarded.choices.map(choice => choice.text), [text]);
    }

    // 4. Send the selected reason, then open the reassigned card with a fresh channel.
    const escalationMessage = await open(digest, escalation, first, "1");
    const escalateOption = encodeMoreRef({ cardId: escalation, version: "1", action: "escalate" });
    const where = { channelId: escalationMessage.body.channel as string, userId: first };
    let pickerStart: number;
    if (isNative(escalationMessage)) {
      // More opens a private menu; its Escalate… button names the card message.
      const more = control(escalationMessage, "menu", { cardId: escalation, version: "1" });
      const menuStart = h.calls.length;
      assert.equal(await click({ ...more, userId: first }), 200);
      const [menu] = h.calls.slice(menuStart).filter(({ method, body }) => method === "chat.postEphemeral" && body.user === first);
      assert.ok(menu);
      const option = interactive(menu.body).find(element =>
        element.value === encodeMoreRef({ cardId: escalation, version: "1", action: "escalate", cardTs: escalationMessage.ts }));
      assert.ok(option, "Missing Escalate… in the More menu");
      pickerStart = h.calls.length;
      assert.equal(await click({ actionId: option.action_id, value: option.value, messageTs: "1796220000.999998", ...where }), 200);
    } else {
      const menu = interactive(escalationMessage.body).find(element => element.action_id === CARD_ACTIONS.more);
      assert.ok(menu?.options?.some(option => option.value === escalateOption));
      pickerStart = h.calls.length;
      assert.equal(await click({
        actionId: CARD_ACTIONS.more, selectedOptionValue: escalateOption, messageTs: escalationMessage.ts, ...where,
      }), 200);
    }
    const [picker] = h.calls.slice(pickerStart).filter(({ method, body }) =>
      method === "chat.postEphemeral" && body.user === first);
    assert.ok(picker);
    const escalationClick = {
      ...control({ body: picker.body, ts: "1796220000.999999" }, "escalate",
        { cardId: escalation, version: "1", reasonId: reason, cardTs: escalationMessage.ts }), userId: first,
    };
    assert.equal(await click(escalationClick), 200);
    click = await h.startChannel(scenario.title + "-after");
    const digestStart = h.calls.length;
    assert.equal((await h.sendDigests()).failed, 0);
    const nextDigests = h.messagesSince(digestStart, next);
    assert.equal(nextDigests.length, 1);
    const routedCard = await open(nextDigests[0], escalation, next, "2");
    const routeReason = fixture.groups.flatMap(group => group.escalation_reasons).find(entry => entry.id === reason);
    assert.ok(routeReason);
    const escalationSummary = person(first).display_name + " escalated the card (" + routeReason.label + ")";
    assert.ok(sections(routedCard)?.some(line => line.split("\n").includes(escalationSummary + ".")));
    assert.equal(await click({
      ...control(routedCard, "decide", { cardId: escalation, version: "2", choiceId: "a" }), userId: next,
    }), 200);

    // 5. Use real controls with the wrong identity. Neither refusal writes a receipt.
    if (edit) {
      const approverDigests = h.messagesSince(digestStart, edit.approver);
      assert.equal(approverDigests.length, 1);
      const edited = await open(approverDigests[0], edit.cardId, edit.approver, "2");
      const approval = control(edited, "decide", { cardId: edit.cardId, version: "2", choiceId: "edited" });
      let before = h.calls.length;
      assert.equal(await click({ ...approval, userId: next }), 200);
      assert.deepEqual(h.calls.slice(before).map(({ method, body }) => [method, body.user, body.text]), [
        ["chat.postEphemeral", next, "This card waits on the assigned approver, who can take that action."],
      ]);
      assert.equal((await activity(edit.cardId)).length, 1);

      const [ownerDigest] = h.messagesSince(0, edit.owner);
      assert.ok(ownerDigest);
      const hidden = control(ownerDigest, "open", { cardId: edit.restrictedCard, version: "1" });
      assert.equal(interactive(ownerDigest.body).length, 2);
      before = h.calls.length;
      assert.equal(await click({ ...hidden, userId: first }), 200);
      assert.deepEqual(h.calls.slice(before).map(({ method, body }) => [method, body.ts, body.user, body.text]), [
        ["chat.update", ownerDigest.ts, undefined, "This card is no longer available to you."],
        ["chat.postEphemeral", undefined, first, "This card is no longer available to you."],
      ]);
      // Decision 37: the update replaces the whole digest, including its other Open control.
      assert.deepEqual(h.calls[before].body.blocks, [{
        type: "section", text: { type: "plain_text", text: "This card is no longer available to you." },
      }]);
      assert.deepEqual((await desk.listActivity(actor(edit.owner), edit.restrictedCard)).receipts, []);
    }

    // 6. Each accepted button write generates one desk receipt and one matching Slack line.
    const choiceReceipts = await activity(choice);
    const routeReceipts = await activity(escalation);
    assert.equal(choiceReceipts.length, 1);
    assert.equal(routeReceipts.length, 2);
    const expected = [
      [choiceReceipts[0], first, "decide", "awaiting_approval", "sent the decision for approval", choiceMessage],
      [routeReceipts[0], first, "escalate", "escalated", escalationSummary, escalationMessage],
      [routeReceipts[1], next, "decide", scenario.routedOutcome,
        scenario.routedOutcome === "done" ? "approved the choice" : "sent the decision for approval", routedCard],
    ] as const;
    const lines = h.calls.filter(({ method, body }) => method === "chat.postMessage" && body.thread_ts);
    assert.equal(lines.length, expected.length);
    for (const [index, [receipt, user, action, outcome, wording, parent]] of expected.entries()) {
      const summary = (action === "escalate" ? wording : person(user).display_name + " " + wording) + " · 14:02";
      assert.partialDeepStrictEqual(receipt, { actor: person(user), action, outcome, summary, at: now.toISOString() });
      assert.partialDeepStrictEqual(lines[index].body, {
        channel: parent.body.channel, thread_ts: parent.ts, text: receipt.summary, mrkdwn: "false",
      });
      assert.deepEqual(sections({ body: lines[index].body, ts: parent.ts }), [receipt.summary]);
    }

    const choicePath = "/v1/cards/" + choice + "/decisions";
    const routePath = "/v1/cards/" + escalation;
    assert.deepEqual(h.writes.filter(write => write.path === choicePath ||
      write.path === routePath + "/actions" || write.path === routePath + "/decisions"), [
      { actor: actor(first), path: choicePath, body: { version: "1", choice_id: "a" } },
      { actor: actor(first), path: routePath + "/actions", body: { version: "1", action: "escalate", reason_id: reason } },
      { actor: actor(next), path: routePath + "/decisions", body: { version: "2", choice_id: "a" } },
    ]);
    assert.equal(h.turns.length, edit ? 1 : 0);

    if (edit) {
      // Decision 37: re-delivering the same signed action keeps one desk record but repeats its line.
      const before = h.calls.length;
      assert.equal(await click(approvalClick), 200);
      assert.deepEqual(await activity(choice), choiceReceipts);
      const repeated = h.calls.slice(before).filter(({ method }) => method === "chat.postMessage");
      assert.deepEqual(repeated, [lines[0]]);
      assert.equal(h.turns.length, 1);
    }
  });
}
