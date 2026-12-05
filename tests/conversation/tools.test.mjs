import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("../..", import.meta.url));

// P06 acceptance: eve shows no tool other than the desk's, the question tool and, since decision 82, read_conversation.
test("eve info lists only the question tool and read_conversation, and the desk is the only connection", () => {
  const info = JSON.parse(execFileSync(
    process.execPath, ["node_modules/eve/bin/eve.js", "info", "--json"],
    { cwd: root, env: { ...process.env, EVE_TELEMETRY_DISABLED: "1" }, encoding: "utf8" },
  ));
  assert.equal(info.status, "ready");
  assert.equal(info.diagnostics?.errors, 0);
  assert.deepEqual(info.tools, ["ask_question", "read_conversation"]);
  assert.deepEqual(readdirSync(new URL("../../agent/connections", import.meta.url)), ["desk.ts"]);
});
