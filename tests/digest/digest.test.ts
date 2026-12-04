import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sendDigests } from "../../agent/lib/digest.ts";
import type { CardSummary, Digest } from "../../agent/lib/desk-types.ts";
import type { Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";

const fixture: Fixture = JSON.parse(readFileSync(
  new URL("../../desks/risqpost/fixtures/desk.json", import.meta.url), "utf8",
));
const now = new Date("2026-12-02T14:02:00Z");
const reviewer = "slack:TTEST:UREVIEW";
const owner = "slack:TTEST:UOWNER";
const actors = {
  [reviewer]: "p-reviewer",
  [owner]: "p-owner",
  "slack:TTEST:UAPPROVE": "p-approver",
  "slack:TTEST:ULEAD": "p-lead",
  "slack:TTEST:ULEGAL": "p-legal",
};
const deskCredential = "fixture-desk-credential";
const slackCredential = "fixture-slack-credential";
process.env.SLACK_BOT_TOKEN = slackCredential;

function setup({ refuseReview = false, reviewChannel = "DUREVIEW" } = {}) {
  const standin = createStandin({ fixture, actors, now: () => now.getTime(), token: deskCredential });
  const opened: string[] = [];
  const messages: URLSearchParams[] = [];

  async function request(path: string, options?: RequestInit) {
    const headers = new Headers(options?.headers);
    headers.set("Authorization", `Bearer ${deskCredential}`);
    const reply = await standin.handle(new Request(`http://desk.test${path}`, { ...options, headers }));
    assert.ok(reply.ok);
    return reply.json();
  }

  const desk = {
    listDigests: (): Promise<{ digests: Digest[] }> => request("/v1/digests"),
    listWaiting: (actor: string): Promise<{ cards: CardSummary[] }> =>
      request("/v1/waiting", { headers: { "X-Desk-Actor": actor } }),
  };

  const slackFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    assert.equal(request.method, "POST");
    assert.equal(request.headers.get("Authorization"), `Bearer ${slackCredential}`);
    const body = new URLSearchParams(await request.text());
    switch (request.url) {
      case "https://slack.com/api/conversations.open": {
        const users = body.get("users");
        assert.ok(users);
        opened.push(users);
        return Response.json({ ok: true, channel: { id: users === "UREVIEW" ? reviewChannel : `D${users}` } });
      }
      case "https://slack.com/api/chat.postMessage":
        messages.push(body);
        return Response.json(refuseReview && body.get("channel") === "DUREVIEW"
          ? { ok: false, error: "fixture-only failure details" }
          : { ok: true, ts: "1.000001" });
      default:
        assert.fail("Unexpected Slack method");
    }
  };

  return { desk, slackFetch, request, opened, messages };
}

test("the stand-in sends one digest each to the reviewer and owner, with the real fixture deadline", async () => {
  const { desk, slackFetch, opened, messages } = setup();

  assert.deepEqual(await sendDigests(now, { desk, slackFetch }), {
    sent: 2, failed: 0, deskUnavailable: false,
  });
  assert.deepEqual(opened, ["UREVIEW", "UOWNER"]);
  assert.deepEqual(messages.map(message => message.get("channel")), ["DUREVIEW", "DUOWNER"]);

  // The fixture makes c-102 due 15 minutes after the stand-in starts.
  const dueAt = new Date(now.getTime() + 15 * 60_000);
  const utc = dueAt.toISOString().slice(11, 16);
  assert.equal(messages[0].get("text"), "3 waiting for you\n1 urgent\nThe oldest is due 2 Dec, " + utc + " UTC");
  assert.match(messages[1].get("text") ?? "", /^2 waiting for you\n/);
  assert.equal(messages[0].get("mrkdwn"), "false");
  const blocks = JSON.parse(messages[0].get("blocks") ?? "[]");
  // A native table, one row per card with its number, and Open 1 to 3 under it.
  const table = blocks.find((block: { type: string }) => block.type === "table");
  assert.equal(table.rows.length, 4);
  const opens = blocks.find((block: { type: string }) => block.type === "actions").elements;
  assert.deepEqual(opens.map((button: { text: { text: string } }) => button.text.text), ["Open 1", "Open 2", "Open 3", "📌 Pin"]);
  assert.match(JSON.stringify(blocks[1]), new RegExp("<!date\\^" + Math.floor(dueAt.getTime() / 1000)));
});

test("escalating c-102 moves its next digest entry from the reviewer to Legal", async () => {
  const { desk, slackFetch, request, opened, messages } = setup();

  await sendDigests(now, { desk, slackFetch });
  opened.length = 0;
  messages.length = 0;
  const receipt = await request("/v1/cards/c-102/actions", {
    method: "POST",
    headers: {
      "X-Desk-Actor": reviewer,
      "Idempotency-Key": "fixture-escalation",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action: "escalate", version: "1", reason_id: "r-legal" }),
  });
  assert.equal(receipt.outcome, "escalated");

  assert.deepEqual(await sendDigests(now, { desk, slackFetch }), {
    sent: 3, failed: 0, deskUnavailable: false,
  });
  assert.deepEqual(opened.toSorted(), ["ULEGAL", "UOWNER", "UREVIEW"]);
  assert.deepEqual(messages.map(message => [
    message.get("channel"), message.get("text")?.split("\n")[0],
  ]).toSorted(), [
    ["DULEGAL", "1 waiting for you"],
    ["DUOWNER", "2 waiting for you"],
    ["DUREVIEW", "2 waiting for you"],
  ]);
});

test("a Slack refusal still lets the next digest through and logs counts only", async (t) => {
  const { desk, slackFetch, messages } = setup({ refuseReview: true });
  const log = t.mock.method(console, "log", () => {});

  assert.deepEqual(await sendDigests(now, { desk, slackFetch }), {
    sent: 1, failed: 1, deskUnavailable: false,
  });
  assert.deepEqual(messages.map(message => message.get("channel")), ["DUREVIEW", "DUOWNER"]);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [["Digests sent: 1. Failed: 1."]]);
});

test("a non-DM channel from Slack is rejected before any digest is sent there", async () => {
  const { desk, slackFetch, messages } = setup({ reviewChannel: "CPUBLIC" });

  assert.deepEqual(await sendDigests(now, { desk, slackFetch }), {
    sent: 1, failed: 1, deskUnavailable: false,
  });
  assert.deepEqual(messages.map(message => message.get("channel")), ["DUOWNER"]);
});

test("a person whose waiting list emptied after listing digests receives nothing", async () => {
  const { desk, slackFetch, opened } = setup();
  const listWaiting = desk.listWaiting;
  desk.listWaiting = actor => actor === owner ? Promise.resolve({ cards: [] }) : listWaiting(actor);

  assert.deepEqual(await sendDigests(now, { desk, slackFetch }), {
    sent: 1, failed: 0, deskUnavailable: false,
  });
  assert.deepEqual(opened, ["UREVIEW"]);
});

test("a desk outage is reported without exposing the error or attempting Slack", async (t) => {
  const { desk, slackFetch, opened, messages } = setup();
  desk.listDigests = async () => { throw new Error("fixture-only desk failure details"); };
  const log = t.mock.method(console, "error", () => {});

  assert.deepEqual(await sendDigests(now, { desk, slackFetch }), {
    sent: 0, failed: 0, deskUnavailable: true,
  });
  assert.deepEqual(opened, []);
  assert.deepEqual(messages, []);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ["Could not read the digest list. Digests sent: 0. Failed: 0."],
  ]);
});
