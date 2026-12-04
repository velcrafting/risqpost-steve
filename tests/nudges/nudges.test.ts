import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CARD_ACTIONS } from "../../agent/lib/card-actions.ts";
import type { CardSummary, Digest } from "../../agent/lib/desk-types.ts";
import { dueInWindow, sendNudges } from "../../agent/lib/nudges.ts";
import type { Fixture } from "../../standin/desk.ts";
import { createStandin } from "../../standin/server.ts";
import { blockLines } from "../support/blocks.ts";

const fixture: Fixture = JSON.parse(readFileSync(new URL("../../desks/risqpost/fixtures/desk.json", import.meta.url), "utf8"));
// The stand-in sets each due time from its start: c-101 at +40 minutes, c-103 at +180.
const start = new Date("2026-12-02T14:02:00Z");
const minutes = (n: number) => new Date(start.getTime() + n * 60_000);
const actors = { "slack:TTEST:UREVIEW": "p-reviewer", "slack:TTEST:UOWNER": "p-owner" };
const token = "fixture-desk-credential";
process.env.SLACK_BOT_TOKEN = "fixture-slack-credential";

function setup() {
  const standin = createStandin({ fixture, actors, now: () => start.getTime(), token });
  const request = async (path: string, actor?: string) => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (actor) headers["X-Desk-Actor"] = actor;
    return (await standin.handle(new Request(`http://desk.test${path}`, { headers }))).json();
  };
  const desk = {
    listDigests: (): Promise<{ digests: Digest[] }> => request("/v1/digests"),
    listWaiting: (actor: string): Promise<{ cards: CardSummary[] }> => request("/v1/waiting", actor),
  };
  const sent: URLSearchParams[] = [];
  const slackFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const body = new URLSearchParams(await request.text());
    if (request.url.endsWith("/conversations.open")) return Response.json({ ok: true, channel: { id: "D" + body.get("users") } });
    sent.push(body);
    return Response.json({ ok: true });
  };
  return { desk, slackFetch, sent };
}

test("an hour before a card is due, its assignee gets one DM with Open and a local time", async () => {
  const { desk, slackFetch, sent } = setup();
  // c-101 is due at +40; a run at -20 covers due times in (+25, +40].
  assert.deepEqual(await sendNudges(minutes(-20), { desk, slackFetch }), { sent: 1, failed: 0, deskUnavailable: false });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].get("channel"), "DUREVIEW");
  const blocks = JSON.parse(sent[0].get("blocks")!);
  const c101 = fixture.cards.find(card => card.id === "c-101")!;
  const due = minutes(40);
  assert.deepEqual(blockLines(blocks), [
    c101.title,
    `⏰ Due in about an hour: <!date^${due.getTime() / 1000}^{date_short_pretty} at {time}|2 Dec, 14:42 UTC>, in your local time`,
  ]);
  assert.equal(blocks[0].accessory.action_id, CARD_ACTIONS.open);
  assert.equal(sent[0].get("text"), `Due in about an hour: ${c101.title} (2 Dec, 14:42 UTC)`);
});

test("runs fifteen minutes apart never nudge the same card twice", async () => {
  const { desk, slackFetch, sent } = setup();
  for (let offset = -60; offset <= 240; offset += 15) await sendNudges(minutes(offset), { desk, slackFetch });
  const nudged = sent.flatMap(body => JSON.parse(body.get("blocks")!).flatMap((block: { accessory?: { value: string } }) =>
    block.accessory ? [JSON.parse(block.accessory.value).cardId] : []));
  // Every waiting card with a due time is nudged exactly once.
  assert.deepEqual(nudged.toSorted(), ["c-101", "c-102", "c-103", "c-201", "c-301"]);
});

test("a card due outside the window, or with no deadline, is left alone", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  const card = (id: string, due_at: string | null): CardSummary =>
    ({ id, version: "1", title: id, group: "g", priority: "normal", due_at });
  assert.deepEqual(dueInWindow([
    card("too-soon", "2026-12-02T12:45:00Z"), card("first", "2026-12-02T12:45:01Z"),
    card("last", "2026-12-02T13:00:00Z"), card("too-late", "2026-12-02T13:00:01Z"), card("none", null),
  ], now).map(card => card.id), ["first", "last"]);
});
