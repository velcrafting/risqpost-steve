import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import openapiTS, { astToString, STRING, tsRecord, UNKNOWN } from "openapi-typescript";

const contract = new URL("../contract/desk.openapi.json", import.meta.url);
const output = new URL("../agent/lib/desk-types.ts", import.meta.url);
// Use the validator bundled with the pinned generator.
const { createConfig } = createRequire(import.meta.resolve("openapi-typescript"))("@redocly/openapi-core");
const redocly = await createConfig({ extends: ["spec"] });
redocly.resolve.http.customFetch = () => {
  throw new Error("The desk contract must validate offline.");
};
const ast = await openapiTS(contract, {
  redocly,
  transform(schema) {
    // A bare object schema permits arbitrary properties in OpenAPI 3.1.
    if (schema.type === "object" && Object.keys(schema).length === 1) {
      return tsRecord(STRING, UNKNOWN);
    }
  },
});
const generated = astToString(ast, { formatOptions: { removeComments: true } });
const expected = `// Generated from contract/desk.openapi.json by pnpm run generate.

${generated}
export type Card = components["schemas"]["Card"];
export type CardSummary = components["schemas"]["CardSummary"];
export type Digest = components["schemas"]["Digest"];
export type Receipt = components["schemas"]["Receipt"];
export type CheckResult = components["schemas"]["CheckResult"];
export type Person = components["schemas"]["Person"];
export type Problem = components["schemas"]["Problem"];
export type ProblemCode = Problem["code"];
export type Priority = CardSummary["priority"];
export type CardState = Card["state"];
export type AllowedAction = Card["allowed"][number];
`;

if (!existsSync(output) || readFileSync(output, "utf8") !== expected) {
  if (process.argv.includes("--check")) {
    console.error("agent/lib/desk-types.ts is stale. Run pnpm run generate.");
    process.exitCode = 1;
  } else {
    writeFileSync(output, expected);
  }
}
