import assert from "node:assert/strict";
import { test } from "node:test";
import { NOT_THAT_STEVE, notThatSteve, parseTypedTime } from "../../agent/lib/commands.ts";
import { blockLines } from "../support/blocks.ts";
import { cardStrings, startSteve } from "../support/harness.ts";

// Expected instants were worked out by hand from the calendar, not from the parser.
const now = new Date("2026-12-02T22:00:00Z");
const at = (text: string) => {
  const typed = parseTypedTime(text, now);
  assert.ok("at" in typed, `${text}: ${"problem" in typed ? typed.problem : ""}`);
  return typed.at.toISOString();
};
const problem = (text: string) => {
  const typed = parseTypedTime(text, now);
  assert.ok("problem" in typed, `${text} should be refused`);
  return typed.problem;
};

test("a typed time with a zone becomes one instant", () => {
  assert.equal(at("2026-12-04 15:00 UTC"), "2026-12-04T15:00:00.000Z");
  assert.equal(at("2026-12-04 3pm America/New_York"), "2026-12-04T20:00:00.000Z");
  assert.equal(at("3 pm -05:00 2026-12-04"), "2026-12-04T20:00:00.000Z");
  // Summer time in Paris is UTC+2.
  assert.equal(at("2026-07-01 15:00 Europe/Paris"), "2026-07-01T13:00:00.000Z");
  assert.equal(at("12am 2026-12-04 GMT"), "2026-12-04T00:00:00.000Z");
});

test("today and tomorrow are read in the typed zone, not the server's", () => {
  // At 22:00 UTC on 2 Dec it is already 3 Dec in Tokyo (UTC+9).
  assert.equal(at("23:30 UTC"), "2026-12-02T23:30:00.000Z");
  assert.equal(at("tomorrow 14:00 UTC"), "2026-12-03T14:00:00.000Z");
  assert.equal(at("today 09:00 +09:00"), "2026-12-03T00:00:00.000Z");
});

test("a time without a zone, or that isn't a time, is refused with a way forward", () => {
  assert.match(problem("15:00"), /Add a zone/);
  assert.match(problem("UTC"), /Add a time/);
  assert.match(problem(""), /Type a time and a zone/);
  assert.match(problem("25:00 UTC"), /isn't a time of day/);
  assert.match(problem("13pm UTC"), /12-hour clock/);
  assert.match(problem("2026-02-30 10:00 UTC"), /doesn't exist/);
  assert.match(problem("10:00 Mars/Olympus"), /doesn't understand/);
  assert.match(problem("10:00 +15:00"), /doesn't understand/);
  // Typed text is escaped before Slack shows it.
  assert.match(problem("10:00 <!channel>"), /&lt;!channel&gt;/);
});

test("/steve shows the person's queue only to them, with no model and no message in the channel", async t => {
  const steve = await startSteve(t);
  assert.equal(await steve.command(""), 200);
  assert.deepEqual(steve.turns, []);
  assert.deepEqual(steve.calls.filter(call => call.method.startsWith("chat.")), []);
  const [reply] = steve.responses;
  assert.equal(reply.body.response_type, "ephemeral");
  const lines = blockLines(reply.body.blocks as never);
  assert.equal(lines[0], "*3 waiting for you*");
  assert.match(lines[1], /^🔴 1 urgent · The oldest (is|was) due <!date\^\d+\^\{date_short_pretty\} at \{time\}\|[^>]+>, in your local time$/);
});

test("/steve for someone with nothing waiting, or unknown to the desk, says so privately", async t => {
  const steve = await startSteve(t);
  await steve.command("", { user: "ULEGAL" });
  await steve.command("waiting", { user: "USTRANGER" });
  const [empty, stranger] = steve.responses;
  assert.deepEqual(blockLines(empty.body.blocks as never), ["*Nothing is waiting for you.*\nEven St. Eve takes the afternoon off."]);
  assert.equal(stranger.body.response_type, "ephemeral");
  assert.match(blockLines(stranger.body.blocks as never)[0], /does not know who you are/);
  for (const text of cardStrings()) assert.ok(!JSON.stringify(steve.responses).includes(text), text);
});

test("/steve time shows the time to the conversation as a local-time token, and nothing else", async t => {
  const steve = await startSteve(t);
  await steve.command("time 2026-12-04 15:00 UTC");
  const [reply] = steve.responses;
  assert.equal(reply.body.response_type, "in_channel");
  assert.deepEqual(blockLines(reply.body.blocks as never), [
    "🕒 Time from <@UREVIEW>: <!date^1796396400^{date_short_pretty} at {time}|4 Dec, 15:00 UTC>, in your local time.",
  ]);
  assert.equal(reply.body.text, "Time: 4 Dec, 15:00 UTC");
  assert.deepEqual(steve.turns, []);
});

test("/steve time without a zone answers privately with help, and shares nothing", async t => {
  const steve = await startSteve(t);
  await steve.command("time 3pm");
  const [reply] = steve.responses;
  assert.equal(reply.body.response_type, "ephemeral");
  assert.match(String(blockLines(reply.body.blocks as never)[0]), /Add a zone/);
});

test("/steve help, an unknown word, or another command never reaches the desk or the model", async t => {
  const steve = await startSteve(t);
  await steve.command("help");
  await steve.command("approve everything");
  await steve.command("", { name: "/other" });
  assert.equal(steve.responses.length, 2);
  for (const reply of steve.responses) {
    assert.equal(reply.body.response_type, "ephemeral");
    assert.match(String(blockLines(reply.body.blocks as never)[0]), /^\*\/steve\* shows what's waiting for you/);
  }
  assert.deepEqual(steve.turns, []);
});

test("/steve bookmark adds one bookmark that opens Steve, and carries no card or person", async t => {
  const steve = await startSteve(t);
  process.env.SLACK_APP_ID = "A0TEST";
  await steve.command("bookmark");
  const added = steve.calls.filter(call => call.method === "bookmarks.add");
  assert.equal(added.length, 1);
  assert.deepEqual(
    [added[0].body.channel_id, added[0].body.type, added[0].body.title, added[0].body.link],
    ["C0SHARED", "link", "What's waiting for me · Steve", "https://slack.com/app_redirect?app=A0TEST&team=TTEST"],
  );
  const [reply] = steve.responses;
  assert.equal(reply.body.response_type, "ephemeral");
  assert.match(String(blockLines(reply.body.blocks as never)[0]), /^Added a bookmark/);
  for (const text of cardStrings()) assert.ok(!JSON.stringify(steve.calls).includes(text), text);
  assert.deepEqual(steve.turns, []);
});

test("/steve bookmark explains what to do when Steve isn't in the conversation or has no app ID", async t => {
  const steve = await startSteve(t, {
    reply: method => method === "bookmarks.add" ? { ok: false, error: "not_in_channel" } : { ok: true },
  });
  process.env.SLACK_APP_ID = "A0TEST";
  await steve.command("bookmark");
  delete process.env.SLACK_APP_ID;
  await steve.command("bookmark");
  const [outside, unset] = steve.responses.map(reply => String(blockLines(reply.body.blocks as never)[0]));
  assert.match(outside, /^Invite Steve to this conversation first/);
  assert.match(unset, /SLACK_APP_ID/);
  // Without an app ID, Steve doesn't call Slack at all.
  assert.equal(steve.calls.filter(call => call.method === "bookmarks.add").length, 1);
});

test("decision 78: /steve steve answers the room with a St. Eve line, and names no real person", async t => {
  const steve = await startSteve(t);
  await steve.command("steve");
  const [reply] = steve.responses;
  assert.equal(reply.body.response_type, "in_channel");
  const [line] = blockLines(reply.body.blocks as never);
  assert.ok(NOT_THAT_STEVE.some(gag => line === `🎩 ${gag}`), String(line));
  assert.deepEqual(steve.turns, []);
  // Every line can come up, and an edge pick stays in range.
  const all = NOT_THAT_STEVE.map((_, i) => blockLines(notThatSteve((i + 0.5) / NOT_THAT_STEVE.length).blocks as never)[0]);
  assert.equal(new Set(all).size, NOT_THAT_STEVE.length);
  assert.equal(blockLines(notThatSteve(0.999999).blocks as never)[0], `🎩 ${NOT_THAT_STEVE.at(-1)}`);
});
