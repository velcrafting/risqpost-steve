import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import contract from "../../contract/desk.openapi.json" with { type: "json" };

const generator = fileURLToPath(new URL("../../scripts/generate-types.mjs", import.meta.url));
// listReceipts and resolveLink: added with the owner's approval for map P12 and P13 (decisions 72 and 73).
// claimCard and releaseCard: added with the owner's approval for decision 75.
// listRooms: service-level, added with the owner's approval for decision 80.
// proposeDraft and suggestEdit: added with the owner's approval for decision 82.
const perPerson = ["listWaiting", "getCard", "checkEdit", "decideCard", "actOnCard", "listActivity", "listReceipts", "resolveLink",
  "claimCard", "releaseCard", "proposeDraft", "suggestEdit", "requestRoomJoin",
  // listSpaces and connectSpaces: optional, added with the owner's approval for decision 90.
  "listSpaces", "connectSpaces",
  // getCardResults: optional, added with the owner's approval for decision 91.
  "getCardResults",
  // actOnScheduled: optional, added with the owner's approval for decision 93.
  "actOnScheduled"];
const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const operations = Object.values(contract.paths).flatMap((path) =>
  methods.filter((method) => Object.hasOwn(path, method)).map((method) => ({
    operationId: path[method].operationId,
    parameters: [...(path.parameters ?? []), ...(path[method].parameters ?? [])],
    responses: path[method].responses,
  })),
);

// listWarRooms: service-level, added with the owner's approval for decision 86.
// listExecs: service-level, added with the owner's approval for decision 87.
// listSchedule: service-level and optional, added with the owner's approval for decision 93.
const serviceLevel = ["listDigests", "listRooms", "listWarRooms", "listExecs", "listSchedule"];

test("the OpenAPI 3.1 desk contract defines exactly the named operations", () => {
  assert.match(contract.openapi, /^3\.1\.\d+$/);
  assert.match(contract.info?.title, /\S/);
  assert.match(contract.info?.version, /\S/);
  assert.deepEqual(operations.map(({ operationId }) => operationId).sort(), [...serviceLevel, ...perPerson].sort());
});

function* references(value) {
  if (value === null || typeof value !== "object") return;
  if (Object.hasOwn(value, "$ref")) yield value.$ref;
  for (const child of Object.values(value)) yield* references(child);
}

test("all contract references resolve and response media types have schemas", () => {
  for (const ref of references(contract)) {
    assert.match(ref, /^#\//, "Expected a local JSON Pointer");
    let target = contract;
    for (const token of decodeURIComponent(ref.slice(2)).split("/")) {
      const key = token.replaceAll("~1", "/").replaceAll("~0", "~");
      assert.ok(target && Object.hasOwn(target, key), `Unresolved reference: ${ref}`);
      target = target[key];
    }
  }

  for (const { operationId, responses } of operations) {
    for (const [status, response] of Object.entries(responses)) {
      for (const [mediaType, { schema }] of Object.entries(response.content ?? {})) {
        assert.ok(schema && typeof schema === "object" && !Array.isArray(schema),
          `${operationId} ${status} ${mediaType} must declare a schema`);
      }
    }
  }
});

test("the desk requires the actor on per-person operations and idempotency on writes", () => {
  for (const { operationId, parameters } of operations) {
    const headers = new Map(parameters
      .filter(({ in: location }) => location === "header")
      .map(({ name, required }) => [name.toLowerCase(), required]));
    if (serviceLevel.includes(operationId)) {
      assert.equal(headers.has("x-desk-actor"), false, operationId);
    } else {
      assert.equal(headers.get("x-desk-actor"), true, operationId);
    }
    if (operationId === "decideCard" || operationId === "actOnCard") {
      assert.equal(headers.get("idempotency-key"), true, operationId);
    }
  }
});

test("the conversation connection allows exactly the eight per-person operations", () => {
  const source = readFileSync(new URL("../../agent/connections/desk.ts", import.meta.url), "utf8");
  const allow = source.match(/\boperations:\s*\{\s*allow:\s*(\[[^\]]*\])/);
  assert.ok(allow, "Expected a literal operations.allow list");
  // The model keeps its eight (decision 82 adds drafts and suggestions); the log, link previews and claims run without a model.
  const commandOnly = ["listReceipts", "resolveLink", "claimCard", "releaseCard", "requestRoomJoin", "listSpaces", "connectSpaces", "getCardResults", "actOnScheduled"];
  assert.deepEqual(JSON.parse(allow[1]).sort(), perPerson.filter(id => !commandOnly.includes(id)).sort());
});

test("generated types are current", () => {
  execFileSync(process.execPath, [generator, "--check"], { stdio: "inherit" });
});

test("the generator rejects stale types without rewriting them", (t) => {
  const temp = mkdtempSync(join(tmpdir(), "desk-types-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const files = ["scripts/generate-types.mjs", "contract/desk.openapi.json", "agent/lib/desk-types.ts"];
  for (const file of files) {
    const copy = join(temp, file);
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(new URL(`../../${file}`, import.meta.url), copy);
  }
  const output = join(temp, "agent/lib/desk-types.ts");
  const stale = readFileSync(output, "utf8") + "// Stale copy\n";
  writeFileSync(output, stale);

  const result = spawnSync(process.execPath, [join(temp, "scripts/generate-types.mjs"), "--check"], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /desk-types\.ts is stale/);
  assert.equal(readFileSync(output, "utf8"), stale);
});
