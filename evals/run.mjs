import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const app = mkdtempSync(join(tmpdir(), "steve-evals-"));
try {
  for (const path of [
    "package.json", "pnpm-lock.yaml", "agent/agent.ts", "agent/instructions.md",
    "agent/connections/desk.ts", "agent/lib/actor.ts", "agent/lib/config.ts",
    "agent/tools/ask_question.ts", "contract/desk.openapi.json",
    "evals/evals.config.ts", "evals/conversation.eval.ts",
  ]) {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    cpSync(join(root, path), join(app, path));
  }
  mkdirSync(join(app, "agent/channels"));
  cpSync(join(root, "evals/local-channel.ts"), join(app, "agent/channels/eve.ts"));
  symlinkSync(join(root, "node_modules"), join(app, "node_modules"), "dir");

  const result = spawnSync(process.execPath, [join(root, "node_modules/eve/bin/eve.js"), "eval"], {
    cwd: app,
    env: {
      ...process.env,
      EVE_TELEMETRY_DISABLED: "1", DESK_URL: "http://127.0.0.1:1", DESK_TOKEN: "eval-only",
    },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  const reports = join(app, ".eve/evals");
  if (existsSync(reports)) cpSync(reports, join(root, ".eve/evals"), { recursive: true });
  rmSync(app, { recursive: true, force: true });
}
