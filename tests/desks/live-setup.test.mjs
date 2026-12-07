import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import manifest from "../../slack/manifest.json" with { type: "json" };

const root = fileURLToPath(new URL("../..", import.meta.url));

function filesUnder(directory) {
  return readdirSync(join(root, directory), { recursive: true, withFileTypes: true })
    // Keep the private local actor map and environment files out of source scans.
    .filter(entry => entry.isFile() && entry.name !== "actors.local.json" && !/^\.env(?:\.|$)/.test(entry.name))
    .map(entry => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

const subjectExceptions = [
  // Uppercase POST in an HTTP method assignment, comparison or method union.
  /(?:\bmethod[ \t]*(?::|===)[ \t]*|"GET"[ \t]*\|[ \t]*)"POST"/g,
  // Slack Web API method names.
  /\bchat\.(?:postMessage|postEphemeral)\b/g,
  // The Slack delivery helper's file name and its import identifier.
  /(?<![\w-])slack-post(?![\w-])/g,
  // File paths into desks, including the stand-in's default fixture.
  /(?<![\w/-])(?:\.\.\/)*desks\/(?:[\w-]+\/)*[\w.-]+/g,
];

function subjectWords(path, source) {
  const exceptions = path === "agent/instructions.md"
    // Steve's own introduction is part of his identity (decision 2).
    ? [...subjectExceptions, /^You are Steve,? from risqpost\./gm]
    : subjectExceptions;
  for (const exception of exceptions) source = source.replace(exception, "");
  return source.split("\n").flatMap((line, index) =>
    [...line.matchAll(/risqpost|post|brand|account|invoice/gi)].map(([word]) => [index + 1, word]));
}

test("the core and stand-in contain no desk subject words", () => {
  const hits = [...filesUnder("agent"), ...filesUnder("standin")].flatMap(path => {
    const nameHits = subjectWords(path, path).map(([, word]) => path + " (filename): " + word);
    const bodyHits = subjectWords(path, readFileSync(join(root, path), "utf8"))
      .map(([line, word]) => path + ":" + line + ": " + word);
    return [...nameHits, ...bodyHits];
  });
  assert.deepEqual(hits, [], hits.join("\n"));
});

test("the subject-word check permits specific infrastructure terms and catches mixed case", () => {
  const path = "agent/instructions.md";
  const allowed = [
    "You are Steve, from risqpost.",
    'if (request.method === "POST") {}',
    'method: "GET" | "POST";',
    'ctx.slack.request("chat.postMessage", {});',
    'ctx.slack.request("chat.postEphemeral", {});',
    'import "./slack-post.ts";',
    'const fixture = "../desks/invoices/fixtures/desk.json";',
  ].join("\n");
  assert.deepEqual(subjectWords(path, allowed), []);
  const drift = "// BrAnD aCcOuNt InVoIcE POST RisqPost";
  assert.deepEqual(subjectWords(path, allowed + "\n" + drift).map(([, word]) => word),
    ["BrAnD", "aCcOuNt", "InVoIcE", "POST", "RisqPost"]);
  assert.deepEqual(subjectWords("agent/other.md", "You are Steve, from risqpost."), [[1, "risqpost"]]);
});

test("the Slack manifest grants exactly the intended access and enables direct messages", () => {
  assert.deepEqual(manifest.oauth_config.scopes, {
    bot: ["app_mentions:read", "chat:write", "commands", "im:history", "im:write", "pins:write", "reactions:write", "bookmarks:write",
      "canvases:write", "links:read", "links:write", "groups:read", "groups:write", "groups:history", "assistant:write",
      "channels:manage", "channels:read", "bookmarks:read", "lists:read", "lists:write"],
  });
  // Decision 93: a shared schedule list per space (`lists:write` to make it, fill it and share it with the rooms,
  // `lists:read` to read its rows so nothing is added twice). Slack offers Lists on paid plans only.
  // Decision 88: the public #steve-hq lobby (`channels:manage` to make it and invite, `channels:read` to find it
  // again and count room members), and the same bookmarks in every room (`bookmarks:read` to not add them twice).
  // Decision 81: Slack's agent messaging. Prompts come from the desk when the Messages tab opens; a fixed
  // list would make Slack refuse them (`static_prompts_configured`), so none is set here.
  assert.equal(manifest.features.assistant_view, undefined);
  assert.equal(manifest.features.agent_view.suggested_prompts, undefined);
  assert.ok(manifest.features.agent_view.agent_description.length <= 300);
  // Decision 80: rooms are private channels Steve creates, names and fills.
  // Decision 82: `groups:history` reads a private conversation a person has open, to draft a reply there.
  // `channels:history` (public channels) stays held.
  // Map P12 and P13 (decisions 60, 72 and 73): a decision-log canvas and card-link previews.
  // Map P11 (decisions 60 and 69): write-only reactions and pins; their read scopes stay held. Bookmarks: see decision 88.
  // Map P07 (decision 60): `commands` carries /steve. The manifest has no URL; the owner sets the
  // command's Request URL once the tunnel runs (docs/run-live.md, step 6).
  assert.deepEqual(manifest.features.slash_commands.map(command => [command.command, command.url]), [["/steve", undefined]]);
  // Map P09: one global shortcut, carried by the same scope and the interactivity Request URL.
  assert.deepEqual(manifest.features.shortcuts.map(shortcut => [shortcut.type, shortcut.callback_id]), [["global", "steve.waiting"]]);
  // Slack rejects event subscriptions without a Request URL unless socket mode is on, and refused
  // placeholder URLs. The owner subscribes to exactly app_mention and message.im, with the real URL,
  // and turns on interactivity once the tunnel runs (docs/run-live.md, step 6).
  assert.equal(manifest.settings.event_subscriptions, undefined);
  assert.equal(manifest.settings.socket_mode_enabled, false);
  assert.equal(manifest.settings.interactivity, undefined);
  assert.equal(Object.hasOwn(manifest, "$type"), false);
  assert.equal(manifest.features.app_home.messages_tab_enabled, true);
  assert.equal(manifest.features.app_home.messages_tab_read_only_enabled, false);
  // Map P06: the Home tab needs no scope, only the app_home_opened event (docs/run-live.md, step 6).
  assert.equal(manifest.features.app_home.home_tab_enabled, true);
});

test("the Slack manifest carries Steve's identity within Slack's limits", () => {
  const info = manifest.display_information;
  assert.equal(info.name, "Steve");
  // Slack: short description up to 140 characters, long description 175 to 4,000.
  assert.ok(info.description.length > 0 && info.description.length <= 140, info.description);
  assert.ok(info.long_description.length >= 175 && info.long_description.length <= 4000);
  assert.match(info.background_color, /^#[0-9a-f]{6}$/i);
  assert.match(info.description, /St\. Eve/);
  // Decision 100: the tagline the owner chose on 7 December 2026.
  assert.match(info.description, /^St\. Eve, patron saint of informed decisions\./);
  assert.equal(manifest.features.bot_user.display_name, "Steve");
});

test("the environment example documents all runtime variables without values", () => {
  // eve reads the Slack secrets and, when hosted, the model key (decision 74) itself.
  const required = new Set(["SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET", "ANTHROPIC_API_KEY", "EVE_TELEMETRY_DISABLED"]);
  for (const path of ["agent", "standin", "scripts"].flatMap(filesUnder)) {
    const source = readFileSync(join(root, path), "utf8");
    for (const [, key] of source.matchAll(/\bprocess\.env\.([A-Z][A-Z0-9_]*)\b/g)) required.add(key);
  }
  const example = readFileSync(join(root, ".env.example"), "utf8").trimEnd().split("\n");
  const keys = [];
  for (const [index, line] of example.entries()) {
    if (!line || line.startsWith("#")) continue;
    assert.ok(/^[A-Z][A-Z0-9_]*=$/.test(line), "Expected a blank assignment on line " + (index + 1));
    assert.ok(/^# \S/.test(example[index - 1] ?? ""), "Expected a comment on line " + index);
    keys.push(line.slice(0, -1));
  }
  assert.deepEqual(keys.sort(), [...required].sort());
});

test("the role switch changes only the owner's mapping and never prints the actor", t => {
  const directory = mkdtempSync(join(tmpdir(), "steve-role-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const path of ["standin", "agent/lib", "desks/risqpost/fixtures"]) {
    mkdirSync(join(directory, path), { recursive: true });
  }
  for (const path of ["standin/as.mjs", "agent/lib/actor.ts", "desks/risqpost/fixtures/desk.json"]) {
    copyFileSync(join(root, path), join(directory, path));
  }
  const map = join(directory, "standin/actors.local.json");
  const actor = "slack:TTEST:UOWNER";
  const other = "slack:TTEST:UOTHER";
  const run = (person, env = {}) => spawnSync(process.execPath, ["standin/as.mjs", person], {
    cwd: directory,
    env: { STEVE_DEMO_ACTOR: actor, ...env },
    encoding: "utf8",
  });

  const initial = run("p-reviewer");
  assert.equal(initial.status, 0, initial.stderr);
  assert.deepEqual(JSON.parse(readFileSync(map, "utf8")), { [actor]: "p-reviewer" });
  writeFileSync(map, JSON.stringify({ [actor]: "p-reviewer", [other]: "p-legal" }) + "\n");
  const before = readFileSync(map, "utf8");
  const invoiceEnv = { STANDIN_FIXTURE: join(root, "desks/invoices/fixtures/desk.json") };
  const unknown = run("p-reviewer", invoiceEnv);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown fixture person ID/);
  assert.equal(readFileSync(map, "utf8"), before);

  const valid = run("p-buyer", invoiceEnv);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(valid.stdout.trim(), "You are now Tav Vellan (p-buyer).");
  assert.deepEqual(JSON.parse(readFileSync(map, "utf8")), { [actor]: "p-buyer", [other]: "p-legal" });
  for (const result of [initial, unknown, valid]) {
    assert.ok(!(result.stdout + result.stderr).includes(actor));
  }

  writeFileSync(map, "broken local map");
  const invalidMap = run("p-buyer", invoiceEnv);
  assert.equal(invalidMap.status, 1);
  assert.equal(readFileSync(map, "utf8"), "broken local map");
});
