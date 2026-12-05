/**
 * Decision 81: the assistant panel, and Steve in a second workspace.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { ASSISTANT_PROMPTS, panelTitle } from "../../agent/lib/assistant.ts";
import { botTokenFor, verifySlackWorkspace } from "../../agent/lib/workspaces.ts";
import { signed, startSteve } from "../support/harness.ts";

const started = (user = "UREVIEW") => ({
  type: "assistant_thread_started",
  assistant_thread: { user_id: user, channel_id: "DPANEL", thread_ts: "1796400000.000100", context: { channel_id: "C0SHARED" } },
});

const prompts = (calls: { method: string; body: Record<string, unknown> }[]) =>
  calls.filter(({ method }) => method === "assistant.threads.setSuggestedPrompts");

test("opening the panel titles it with the person's queue and offers four prompts, with no model", async t => {
  const steve = await startSteve(t);
  assert.equal(await steve.event(started()), 200);
  assert.deepEqual(steve.turns, []);
  const [call] = prompts(steve.calls);
  assert.equal(call.body.channel_id, "DPANEL");
  assert.equal(call.body.thread_ts, "1796400000.000100");
  assert.equal(call.body.title, "3 waiting for you, 1 urgent");
  assert.deepEqual(JSON.parse(String(call.body.prompts)), ASSISTANT_PROMPTS);
});

test("opening Steve's Messages tab as an agent sets the prompts at its top, with no thread", async t => {
  const steve = await startSteve(t);
  await steve.event({ type: "app_home_opened", user: "UREVIEW", channel: "DUREVIEW", tab: "messages" });
  const [call] = prompts(steve.calls);
  assert.equal(call.body.channel_id, "DUREVIEW");
  assert.equal(call.body.thread_ts, undefined);
  assert.equal(call.body.title, "3 waiting for you, 1 urgent");
  assert.equal(steve.calls.some(({ method }) => method === "views.publish"), false);
  // The Home tab still publishes the Home view, and suggests nothing.
  await steve.event({ type: "app_home_opened", user: "UREVIEW", channel: "DUREVIEW", tab: "home" });
  assert.equal(prompts(steve.calls).length, 1);
  assert.equal(steve.calls.filter(({ method }) => method === "views.publish").length, 1);
});

test("a person the desk doesn't know still gets the prompts, and no card count", async t => {
  const steve = await startSteve(t);
  await steve.event(started("USTRANGER"));
  assert.equal(prompts(steve.calls)[0].body.title, "Ask me about your decisions");
  assert.equal(panelTitle([]), "Nothing is waiting for you");
  assert.equal(panelTitle([{ priority: "normal" }]), "1 waiting for you");
});

test("a second workspace's app: its own signing secret is accepted and its own token is used", async t => {
  const steve = await startSteve(t, {
    actors: { "slack:TSANDBOX:UREVIEW": "p-reviewer" },
    env: { SLACK_SIGNING_SECRET_SANDBOX: "second-app-signature", SLACK_BOT_TOKEN_TSANDBOX: "second-app-credential" },
  });
  const body = JSON.stringify({ type: "event_callback", event_id: "E2", team_id: "TSANDBOX", authorizations: [{ team_id: "TSANDBOX" }], event: started() });
  assert.equal(await steve.deliver(signed(body, "application/json", "second-app-signature")), 200);
  const index = steve.calls.findIndex(({ method }) => method === "assistant.threads.setSuggestedPrompts");
  assert.ok(index >= 0);
  assert.equal(steve.calls[index].body.title, "3 waiting for you, 1 urgent");
  assert.equal(steve.tokens[index], "second-app-credential");

  // The first workspace keeps the first token.
  const before = steve.calls.length;
  await steve.event(started());
  const own = steve.calls.findIndex(({ method }, i) => i >= before && method === "assistant.threads.setSuggestedPrompts");
  assert.equal(steve.tokens[own], "slack-test-credential");

  // A request signed with a secret no app has is refused.
  const refused = steve.calls.length;
  assert.notEqual(await steve.deliver(signed(body, "application/json", "nobody's-signature")), 200);
  assert.equal(steve.calls.length, refused);
});

test("the signature check refuses old, malformed and forged requests", t => {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { SLACK_SIGNING_SECRET: "first", SLACK_SIGNING_SECRET_OTHER: "second", SLACK_BOT_TOKEN: "default-credential" };
  const now = 1_796_400_000_000;
  const request = (secret: string, at = now / 1000, body = "{}") => new Request("https://agent.invalid/", {
    method: "POST", body,
    headers: {
      "x-slack-request-timestamp": String(at),
      "x-slack-signature": `v0=${createHmac("sha256", secret).update(`v0:${at}:${body}`).digest("hex")}`,
    },
  });
  assert.equal(verifySlackWorkspace(request("first"), "{}", now), true);
  assert.equal(verifySlackWorkspace(request("second"), "{}", now), true);
  assert.equal(verifySlackWorkspace(request("third"), "{}", now), false);
  assert.equal(verifySlackWorkspace(request("first", now / 1000 - 301), "{}", now), false);
  assert.equal(verifySlackWorkspace(request("first"), "{\"changed\":1}", now), false);
  assert.equal(verifySlackWorkspace(new Request("https://agent.invalid/", { method: "POST" }), "{}", now), false);

  assert.equal(botTokenFor({ teamId: "TOTHER" }), "default-credential");
  assert.equal(botTokenFor({}), "default-credential");
  process.env.SLACK_BOT_TOKEN_TOTHER = "other-credential";
  assert.equal(botTokenFor({ teamId: "TOTHER" }), "other-credential");
  assert.equal(botTokenFor({ teamId: "../x" }), "default-credential");
});
