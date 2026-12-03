import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { CARD_ACTIONS } from "../../agent/lib/card-actions.ts";
import { createFakeSlack } from "../support/fake-slack.ts";
import { signSlackAction } from "../support/sign-slack.ts";

test("a signed Edit click opens one turn at the card's thread root as the clicker", async t => {
  const signingSecret = "slack-test-signature";
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { SLACK_SIGNING_SECRET: signingSecret, SLACK_BOT_TOKEN: "slack-test-credential" };
  const fake = createFakeSlack(() => ({ ok: true, channel: { id: "DTEST", is_im: true } }));
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, "https://slack.com");
    return fake.fetch(new Request(`https://slack.invalid${url.pathname}`, request));
  });
  const { default: channel } = await import("../../agent/channels/slack.ts");
  const route = channel.routes.find(route => route.transport !== "websocket" && route.method === "POST");
  assert.ok(route && route.transport !== "websocket");
  const { handler } = route;

  const unavailable = (): never => assert.fail("Unexpected session operation");
  const turns: { address: string; message: unknown; options: unknown }[] = [];
  async function deliver(request: Request) {
    const pending: Promise<unknown>[] = [];
    const response = await handler(request, {
      from: address => ({
        send(message, options) {
          turns.push({ address, message, options });
          return Promise.resolve({ sessionId: "test-session" } as Awaited<ReturnType<typeof this.send>>);
        },
        create: unavailable, respond: unavailable, cancel: unavailable,
        clear: unavailable, compact: unavailable, end: unavailable,
      }),
      resolveSession: unavailable, attachSession: unavailable, to: unavailable,
      params: {}, experimental: { subscriptions: { emit: unavailable } },
      waitUntil: task => pending.push(task), requestIp: null,
      describe: unavailable, listSkillFiles: unavailable, readSkill: unavailable, invokeTool: unavailable,
    });
    assert.equal(response.status, 200);
    await Promise.all(pending);
  }

  const threadTs = "1796220120.000001";
  const messageTs = "1796220120.000002";
  await deliver(signSlackAction(signingSecret, {
    actionId: CARD_ACTIONS.edit, value: JSON.stringify({ cardId: "c-103", version: "2" }),
    threadTs, messageTs,
  }));
  assert.equal(turns.length, 1);
  assert.equal(turns[0].address, `DTEST:${threadTs}`);
  assert.match(String(turns[0].message), /change the wording.*"cardId":"c-103","version":"2"/);
  const auth = { authenticator: "slack-webhook", principalId: "slack:TTEST:UREVIEW", principalType: "user" };
  assert.partialDeepStrictEqual(turns[0].options, { auth, state: { channelId: "DTEST", threadTs } });
  assert.deepEqual(fake.calls, []);

  const url = "https://agent.invalid/eve/v1/slack";
  const body = JSON.stringify({
    type: "event_callback", event_id: "ETEST", team_id: "TTEST",
    event: {
      type: "message", channel_type: "im", channel: "DTEST", user: "UREVIEW",
      thread_ts: threadTs, ts: "1796220120.000003", text: "Thanks for the kind words.",
    },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", signingSecret).update(`v0:${timestamp}:${body}`).digest("hex");
  await deliver(new Request(url, {
    method: "POST", body,
    headers: {
      "content-type": "application/json", "x-slack-request-timestamp": String(timestamp),
      "x-slack-signature": `v0=${digest}`,
    },
  }));
  assert.equal(turns.length, 2);
  assert.equal(turns[1].address, turns[0].address);
  assert.match(String(turns[1].message), /Thanks for the kind words\./);
  assert.partialDeepStrictEqual(turns[1].options, { auth });
});
