import assert from "node:assert/strict";
import { test } from "node:test";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { createStandin } from "../../standin/server.ts";

// eve documents providedArguments, but its public direct-call surface omits deferred
// connection tools. Exercise the pinned eve OpenAPI client without starting a turn.
const eve = new URL("../../node_modules/eve/dist/src/", import.meta.url);
const { ContextContainer, contextStorage } = await import(new URL("context/container.js", eve));
const { SessionKey } = await import(new URL("context/keys.js", eve));
const { OpenApiConnectionClient } = await import(new URL("runtime/connections/openapi-client.js", eve));

const reviewer = "slack:TTEST:UREVIEW";
const bot = { principalId: "slack:TTEST:bot:UBOT", principalType: "service" };
const credential = "desk-test-credential";
const origin = "https://desk.invalid";

test("the desk tool hides and replaces caller and idempotency inputs", async t => {
  const originalEnv = process.env;
  t.after(() => { process.env = originalEnv; });
  process.env = { DESK_URL: origin, DESK_TOKEN: credential };
  const { default: connection } = await import("../../agent/connections/desk.ts");
  const standin = createStandin({
    fixture, actors: { [reviewer]: "p-reviewer" }, token: credential,
    now: () => Date.parse("2026-12-02T14:02:00Z"),
  });
  t.after(() => standin.close());
  const requests = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const request = new Request(input, init);
    assert.equal(new URL(request.url).origin, origin);
    requests.push(request.clone());
    return standin.handle(request);
  });
  const client = new OpenApiConnectionClient({
    connectionName: "desk", spec: connection.spec, url: connection.baseUrl,
    authorization: connection.auth, toolCall: connection.toolCall,
  });
  t.after(() => client.close());
  const operation = (await client.getToolMetadata()).find(tool => tool.name === "decideCard");
  assert.ok(operation);
  for (const name of ["X-Desk-Actor", "Idempotency-Key"]) {
    assert.ok(!Object.hasOwn(operation.inputSchema.properties, name));
    assert.ok(!operation.inputSchema.required.includes(name));
  }

  function call(current) {
    const context = new ContextContainer();
    context.set(SessionKey, { sessionId: "test-session", auth: { current } });
    return contextStorage.run(context, () => client.executeTool("decideCard", {
      cardId: "c-103",
      body: { version: "1", text: "Thanks for the kind words." },
      "X-Desk-Actor": "slack:TTEST:UOTHER",
      "Idempotency-Key": "forged-key",
    }, { callId: "test-call" }));
  }

  for (const caller of [bot, undefined]) {
    await assert.rejects(call(caller), /Steve acts only for a person he can identify/);
  }
  assert.deepEqual(requests, []);

  const result = await call({ principalId: reviewer, principalType: "user" });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.get("X-Desk-Actor"), reviewer);
  assert.equal(requests[0].headers.get("Idempotency-Key"), "test-call");
  assert.equal(result.status, 200);
  assert.equal(result.body.actor.id, "p-reviewer");
});

test("only the four per-person desk writes require approval", async () => {
  const { default: connection } = await import("../../agent/connections/desk.ts");
  const expected = {
    listWaiting: "not-applicable", getCard: "not-applicable", checkEdit: "not-applicable",
    decideCard: "user-approval", actOnCard: "user-approval", listActivity: "not-applicable",
    proposeDraft: "user-approval", suggestEdit: "user-approval",
  };
  assert.deepEqual(connection.operations.allow.toSorted(), Object.keys(expected).toSorted());
  for (const [operation, policy] of Object.entries(expected)) {
    assert.equal(await connection.approval({ toolName: `desk__${operation}` }), policy);
  }
});
