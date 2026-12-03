import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = fileURLToPath(new URL("../..", import.meta.url));
const excluded = new Set(["node_modules", ".git", ".eve", ".output", ".env.local"]);

function repositoryFiles() {
  const paths = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root, encoding: "utf8",
  }).split("\0").filter(path => path && !path.split("/").some(part => excluded.has(part)));
  return [...new Set(paths)].flatMap(path => {
    const absolute = join(root, path);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) return [{ path, read: () => readlinkSync(absolute) }];
    if (stat?.isFile()) return [{ path, read: () => readFileSync(absolute, "utf8") }];
    return [];
  });
}

const credentialShapes = [
  ["Slack token", /\bxox(?:[aboprs]|e(?:\.[a-z]+)?)-[\w-]{10,}|\bxapp-[\w-]{10,}/i],
  ["bearer token", /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{16,}(?=$|[\s"'\x60,;])|\beyJ[\w-]{5,}\.[\w-]{8,}\.[\w-]{10,}/i],
  ["desk token assignment", /\bDESK_TOKEN["']?[ \t]*[:=][ \t]*["']?[A-Za-z0-9._~+/=-]{16,}(?=$|[\s"'\x60,;])/],
  ["Slack signing secret shape", /\b[a-f0-9]{32}\b/i],
];

function credentialHits(source) {
  return source.split("\n").flatMap((line, index) =>
    credentialShapes.filter(([, shape]) => shape.test(line)).map(([kind]) => [index + 1, kind]));
}

test("repository files contain no known credential shapes", () => {
  const hits = repositoryFiles().flatMap(({ path, read }) =>
    credentialHits(read()).map(([line, kind]) => path + ":" + line + " " + kind));
  // Leave the matched content out of the output, even when the guard finds a hit.
  assert.deepEqual(hits, [], hits.join("\n"));
});

test("the credential guard detects planted shapes without flagging placeholders", () => {
  const opaque = ["01234567", "89abcdef", "A1B2C3D4"].join("");
  const signing = ["SLACK_SIGNING", "_SECRET", "=", "1234abcd".repeat(4)].join("");
  const examples = [
    ["xox" + "b", "0000000000", opaque].join("-"),
    "Authorization: " + "Bearer " + opaque,
    "DESK_TOKEN=" + opaque,
    signing,
    "SLACK_SIGNING_SECRET=",
    "DESK_TOKEN=",
    "SLACK_BOT_TOKEN=",
  ];
  assert.deepEqual(credentialHits(examples.join("\n")), [
    [1, "Slack token"], [2, "bearer token"], [3, "desk token assignment"], [4, "Slack signing secret shape"],
  ]);
});

// Split the search terms so the guard source remains covered by its own scan.
const subjects = new RegExp("\\b(?:" + [
  "risq" + "po" + "st", "po" + "sts?", "br" + "ands?", "ac" + "counts?", "inv" + "oices?",
].join("|") + ")\\b", "gi");

const infrastructure = [
  // P07's exceptions for protocol methods, Slack API names, the helper name and desk paths.
  /(?:\bmethod[ \t]*(?::|===)[ \t]*|"GET"[ \t]*\|[ \t]*)"POST"/g,
  /\bchat\.(?:postMessage|postEphemeral)\b/g,
  /(?<![\w-])slack-post(?![\w-])/g,
  /(?<![\w/-])(?:\.\.\/)*desks\/(?:[\w-]+\/)*[\w.-]+/g,
  // Other spellings of the HTTP method in protocol code and tests.
  /(?:assert\.equal\(request\.method, |\bcall(?:<[^>]+>)?\(|\? "GET" : )"POST"/g,
  /\bcase "POST":/g,
];

const fileExceptions = {
  // Steve's introduction, as in P07 and decision 2.
  "agent/instructions.md": [/^You are Steve,? from risqpost\./gm],
  // Repository identity and publication policy in the required metadata.
  "AGENTS.md": [/^# risqpost-steve$/gm, /company name other than risqpost, no real account/g],
  "REPO_PROFILE.json": [/"(?:Maintained risqpost-steve project\.|risqpost-steve)"/g],
  "package.json": [/"name": "risqpost-steve"/g, /"description": "Steve from risqpost:/g],
  // OpenAPI operation keys and the matching list of methods used by its validator.
  "contract/desk.openapi.json": [/^\s*"post": \{/gm],
  "tests/contract/desk.test.mjs": [/"get", "put", "post", "delete"/g],
  // These assertions identify fixture data and journeys rather than core behavior.
  "tests/standin/desk.test.ts": [/the brand's rules don't allow/g],
  "tests/e2e/six-beats.test.ts": [/six beats on risqpost/g, /digest, choice, restart and receipts on invoices/g],
};

const contractPath = "contract/desk.openapi.json";
const knownDescriptions = [
  // Fixed contract, decision 17. Keep these exact exceptions under a failing test below.
  ["What the card belongs to, in the desk's own words. For ", "risq" + "po" + "st", ", the ", "ac" + "count", "."].join(""),
  ["The thing to decide about. For ", "risq" + "po" + "st", ", the ", "po" + "st", "."].join(""),
];

function subjectHits(path, source) {
  const exemptions = [...infrastructure, ...(fileExceptions[path] ?? [])];
  return source.split("\n").flatMap((line, index) => {
    if (path === "tests/e2e/repository.test.mjs") {
      // Exact regex literals in this table describe the approved exceptions.
      for (const pattern of [...infrastructure, ...Object.values(fileExceptions).flat()]) {
        line = line.replace(String(pattern), "");
      }
    }
    for (const exception of exemptions) line = line.replace(exception, "");
    return [...line.matchAll(subjects)].map(([word]) => path + ":" + (index + 1) + " " + word);
  });
}

test("repository filenames and content stay independent of the desk subject", () => {
  const hits = repositoryFiles().flatMap(({ path, read }) => {
    // Fixture materials, design prose, and the targeted desk check use subject terms on purpose.
    if (/^(desks\/|docs\/|tests\/desks\/|README\.md$)/.test(path)) return [];
    let source = read();
    if (path === contractPath) {
      for (const description of knownDescriptions) source = source.replace(JSON.stringify(description), "");
    }
    return [...subjectHits(path, path), ...subjectHits(path, source)];
  });
  assert.deepEqual(hits, [], hits.join("\n"));
});

test("the fixed desk contract describes fields without subject examples", {
  todo: "DEFECT: fixed contract still names the first desk and its domain in two field descriptions",
}, () => {
  const hits = subjectHits(contractPath, readFileSync(join(root, contractPath), "utf8"));
  assert.deepEqual(hits, [], hits.join("\n"));
});
