/**
 * Drive Steve's real Slack channel with signed requests, a fake Slack and the
 * in-process stand-in desk. No network, no model.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { TestContext } from "node:test";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import type { Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { createFakeSlack, type SlackMessageCall } from "./fake-slack.ts";

export const signingSecret = "slack-test-signature";
const deskOrigin = "http://desk.invalid";
const deskCredential = "desk-test-credential";

export async function startSteve(t: TestContext, {
  actors = { "slack:TTEST:UREVIEW": "p-reviewer", "slack:TTEST:ULEGAL": "p-legal" } as Record<string, string>,
  now = Date.parse("2026-12-02T14:02:00Z"),
  publicUrl = undefined as string | undefined,
  env = {} as Record<string, string>,
  /** Decision 91: minutes from a decision to the stand-in's made-up results. */
  resultsAfterMinutes = undefined as number | undefined,
  reply = (method: string, body: SlackMessageCall): Record<string, unknown> =>
    method === "conversations.open" ? { ok: true, channel: { id: "D" + body.users } } : { ok: true, ts: "1796220200.000001" },
} = {}) {
  const standin = createStandin({ fixture: fixture as Fixture, actors, token: deskCredential, now: () => now, publicUrl, resultsAfterMinutes });
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = {
    SLACK_SIGNING_SECRET: signingSecret, SLACK_BOT_TOKEN: "slack-test-credential",
    DESK_URL: deskOrigin, DESK_TOKEN: deskCredential, ...env,
  };
  const responses: { url: string; body: Record<string, unknown> }[] = [];
  const fake = createFakeSlack((method, body) => reply(method, body) as { ok: boolean });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === deskOrigin) return standin.handle(request);
    if (url.origin === "https://hooks.slack.com") {
      responses.push({ url: request.url, body: await request.json() as Record<string, unknown> });
      return new Response("ok");
    }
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
    return (await deliverFull(request)).status;
  }

  async function deliverFull(request: Request) {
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
    await Promise.all(pending);
    return response;
  }

  /** A signed interaction payload, such as a form's submission; the whole response, for its body. */
  async function interact(payload: Record<string, unknown>) {
    const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
    const response = await deliverFull(signed(body, "application/x-www-form-urlencoded"));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> : null };
  }

  /** A signed Events API callback. */
  function event(event: Record<string, unknown>, team = "TTEST") {
    const body = JSON.stringify({ type: "event_callback", event_id: "E" + Math.random(), team_id: team, event });
    return deliver(signed(body, "application/json"));
  }

  /** A signed slash command, as Slack sends it: form-encoded. */
  function command(text: string, { user = "UREVIEW", channel = "C0SHARED", name = "/steve" } = {}) {
    const body = new URLSearchParams({
      command: name, text, user_id: user, user_name: "person", team_id: "TTEST", channel_id: channel,
      response_url: "https://hooks.slack.com/commands/TTEST/1/test", trigger_id: "1.2.3",
    }).toString();
    return deliver(signed(body, "application/x-www-form-urlencoded"));
  }

  /** A write straight to the desk, as another surface would make it. */
  function deskWrite(path: string, actor: string, body: unknown) {
    return standin.handle(new Request(deskOrigin + path, {
      method: "POST", body: JSON.stringify(body),
      headers: {
        Authorization: `Bearer ${deskCredential}`, "X-Desk-Actor": actor, "Idempotency-Key": `test-${Math.random()}`,
        "Content-Type": "application/json",
      },
    }));
  }

  /** A read straight from the desk, as a person. */
  async function deskRead(path: string, actor: string): Promise<unknown> {
    const response = await standin.handle(new Request(deskOrigin + path, {
      headers: { Authorization: `Bearer ${deskCredential}`, "X-Desk-Actor": actor },
    }));
    return response.json();
  }

  return { calls: fake.calls, tokens: fake.tokens, turns, responses, deliver, interact, event, command, standin, deskWrite, deskRead };
}

export function signed(body: string, contentType: string, secret = signingSecret) {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
  return new Request("https://agent.invalid/eve/v1/slack", {
    method: "POST", body,
    headers: {
      "content-type": contentType, "x-slack-request-timestamp": String(timestamp), "x-slack-signature": `v0=${digest}`,
    },
  });
}

/** Every text string in the fixture that only a card would show. */
export function cardStrings(): string[] {
  return (fixture as Fixture).cards.flatMap(card => [
    card.title, card.item.text, card.why, ...card.choices.map(choice => choice.text),
  ]);
}
