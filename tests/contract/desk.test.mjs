import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import contract from "../../contract/desk.openapi.json" with { type: "json" };

const perPerson = ["listWaiting", "getCard", "checkEdit", "decideCard", "actOnCard", "listActivity"];
const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const operations = Object.values(contract.paths).flatMap((path) =>
  methods.filter((method) => Object.hasOwn(path, method)).map((method) => ({
    operationId: path[method].operationId,
    parameters: [...(path.parameters ?? []), ...(path[method].parameters ?? [])],
  })),
);

test("the OpenAPI 3.1 desk contract defines exactly the seven named operations", () => {
  assert.match(contract.openapi, /^3\.1\.\d+$/);
  assert.deepEqual(operations.map(({ operationId }) => operationId).sort(), ["listDigests", ...perPerson].sort());
});

test("the desk requires the actor on per-person operations and idempotency on writes", () => {
  for (const { operationId, parameters } of operations) {
    const headers = new Map(parameters
      .filter(({ in: location }) => location === "header")
      .map(({ name, required }) => [name.toLowerCase(), required]));
    if (operationId === "listDigests") {
      assert.equal(headers.has("x-desk-actor"), false, operationId);
    } else {
      assert.equal(headers.get("x-desk-actor"), true, operationId);
    }
    if (operationId === "decideCard" || operationId === "actOnCard") {
      assert.equal(headers.get("idempotency-key"), true, operationId);
    }
  }
});

test("the conversation connection allows exactly the six per-person operations", () => {
  const source = readFileSync(new URL("../../agent/connections/desk.ts", import.meta.url), "utf8");
  const allow = source.match(/\boperations:\s*\{\s*allow:\s*(\[[^\]]*\])/);
  assert.ok(allow, "Expected a literal operations.allow list");
  assert.deepEqual(JSON.parse(allow[1]).sort(), [...perPerson].sort());
});

test("the contract passes OpenAPI validation and generated types are current", () => {
  const generator = fileURLToPath(new URL("../../scripts/generate-types.mjs", import.meta.url));
  execFileSync(process.execPath, [generator, "--check"], { stdio: "inherit" });
});
