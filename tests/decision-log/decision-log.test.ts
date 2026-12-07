import assert from "node:assert/strict";
import { test } from "node:test";
import { drawDecisionLog } from "../../agent/lib/decision-log.ts";
import type { Receipt } from "../../agent/lib/desk-types.ts";
import fixture from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import { blockLines } from "../support/blocks.ts";
import type { SlackMessageCall } from "../support/fake-slack.ts";
import { cardStrings, startSteve } from "../support/harness.ts";

const canvasReply = (method: string, body: SlackMessageCall): Record<string, unknown> =>
  method === "canvases.create" ? { ok: true, canvas_id: "F0CANVAS" }
    : method === "conversations.open" ? { ok: true, channel: { id: "D" + body.users } } : { ok: true };

const argument = (value: unknown) => typeof value === "string" ? JSON.parse(value) : value;

test("/steve log makes a read-only canvas of recent decisions and shares it only with the asker", async t => {
  const steve = await startSteve(t, { now: Date.now(), reply: canvasReply });
  const card = fixture.cards.find(card => card.id === "c-103")!;
  const held = await steve.deskWrite("/v1/cards/c-103/actions", "slack:TTEST:UREVIEW", { version: "1", action: "hold", note: "Waiting on the customer." });
  assert.equal(held.status, 200);

  assert.equal(await steve.command("log"), 200);
  assert.deepEqual(steve.turns, []);
  const create = steve.calls.find(call => call.method === "canvases.create")!;
  const { type, markdown } = argument(create.body.document_content);
  assert.equal(type, "markdown");
  assert.match(markdown, new RegExp(`\\*\\*${card.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\*\\* · Held: `));
  assert.match(markdown, /^## \d{4}-\d{2}-\d{2}$/m);
  // Cards the asker never touched stay out.
  for (const text of cardStrings().filter(text => text !== card.title)) assert.ok(!markdown.includes(text), text);

  const access = steve.calls.find(call => call.method === "canvases.access.set")!;
  assert.equal(access.body.canvas_id, "F0CANVAS");
  assert.equal(access.body.access_level, "read");
  assert.deepEqual(argument(access.body.user_ids), ["UREVIEW"]);
  // The reply goes only to the asker, with the canvas link; nothing is sent to the conversation.
  const [reply] = steve.responses;
  assert.equal(reply.body.response_type, "ephemeral");
  assert.match(blockLines(reply.body.blocks as never)[0], /<https:\/\/app\.slack\.com\/docs\/TTEST\/F0CANVAS\|open the canvas>/);
  assert.deepEqual(steve.calls.filter(call => call.method.startsWith("chat.")), []);
});

test("/steve log with nothing decided makes no canvas", async t => {
  const steve = await startSteve(t, { now: Date.now(), reply: canvasReply });
  await steve.command("log");
  assert.deepEqual(steve.calls.filter(call => call.method.startsWith("canvases.")), []);
  assert.match(blockLines(steve.responses[0].body.blocks as never)[0], /Nothing was decided in the last 7 days/);
});

test("the log shows typed text as text and groups by day, newest first", () => {
  const person = { id: "p-x", display_name: "Ana *Bold*" };
  const receipt = (at: string, summary: string): Receipt => ({
    id: at, card_id: "c-9", action: "decide", outcome: "done", actor: person, at, summary, next: person,
  });
  const markdown = drawDecisionLog(
    [receipt("2026-12-01T09:00:00Z", "first"), receipt("2026-12-03T10:30:00Z", "# not a heading <!here>")],
    new Map([["c-9", "Refund_policy"]]),
    new Date("2026-12-04T12:00:00Z"),
  );
  const lines = markdown.split("\n");
  assert.ok(lines.indexOf("## 2026-12-03") < lines.indexOf("## 2026-12-01"));
  assert.ok(lines.includes("- 10:30 UTC · **Refund\\_policy** · Decided → Ana \\*Bold\\*: \\# not a heading \\<!here\\>"));
});

// Seen live: the desk's summary ends with its own time, so the line said it twice.
test("a log line gives its time once, even when the desk's summary ends with it", () => {
  const person = { id: "p-x", display_name: "Ana" };
  const markdown = drawDecisionLog(
    [{ id: "r1", card_id: "c-9", action: "decide", outcome: "done", actor: person, at: "2026-12-03T10:30:00Z", summary: "Ana approved the reply · 10:30" }],
    new Map([["c-9", "Refund"]]), new Date("2026-12-04T12:00:00Z"),
  );
  assert.ok(markdown.split("\n").includes("- 10:30 UTC · **Refund** · Decided: Ana approved the reply"), markdown);
});
