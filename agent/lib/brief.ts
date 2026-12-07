/**
 * Decision 87: the executive brief. A short DM to each person the desk names
 * as an executive, with the period's numbers, and a canvas only they can open:
 * a short narrative, who carried the load, risks caught before anything went
 * out, and what waits on them. Built from the desk's receipts as that person
 * may see them, so the desk's visibility rule holds.
 *
 * The narrative is the one place a model writes outside a conversation. It is
 * given numbers and people's names only, never a card's text, and has no tools.
 * With the model off or failing, a templated paragraph says the same.
 */
import type { SlackHandle } from "eve/channels/slack";
import { canvasLink, clock, escapeCanvas, withoutClock } from "./canvas.ts";
import { escapeSlack, type Drawn } from "./cards.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Card, CardResult, CardSummary, Receipt } from "./desk-types.ts";
import { resultLine, resultsAs } from "./results.ts";
import { deskRooms } from "./room-slack.ts";
import { sendToDm } from "./slack-post.ts";

type Request = SlackHandle["request"];
const DAY = 24 * 60 * 60_000;

export type Period = "day" | "week";
const PERIOD_DAYS: Record<Period, number> = { day: 1, week: 7 };
const PERIOD_WORDS: Record<Period, string> = { day: "today", week: "this week" };

export type BriefFacts = {
  period: Period;
  /** The group the receipts belong to, when they all share one; otherwise "The desk". */
  scope: string;
  decisions: number;
  /** Median minutes from a card's arrival to its decision, when the desk gives arrival times. */
  medianMinutes: number | null;
  escalations: number;
  misses: number;
  load: { name: string; actions: number }[];
  risks: { at: string; title: string; what: string }[];
  waiting: { title: string; due_at?: string | null; urgent: boolean }[];
  desk?: { waiting: number; urgent: number; held: number; awaiting_approval: number };
  /** Decision 91: how the period's decisions landed, where the desk has results. */
  results?: { title: string; result: CardResult }[];
};

const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
};

/** The numbers, from the desk's receipts and cards as this person may see them. */
export function briefFacts(period: Period, receipts: Receipt[], cards: Map<string, Card>, waiting: CardSummary[], now: Date): BriefFacts {
  const groups = new Set([...cards.values()].map(card => card.group));
  const decided = receipts.filter(receipt => receipt.action === "decide" && receipt.outcome === "done");
  const minutes = decided.flatMap(receipt => {
    const arrived = cards.get(receipt.card_id)?.item.at;
    return arrived ? [(Date.parse(receipt.at) - Date.parse(arrived)) / 60_000] : [];
  });
  const late = (receipt: Receipt) => {
    const due = cards.get(receipt.card_id)?.due_at;
    return Boolean(due && Date.parse(receipt.at) > Date.parse(due));
  };
  const finishedLate = new Set(decided.filter(late).map(receipt => receipt.card_id));
  const openOverdue = [...cards.values()].filter(card => card.state !== "done" && card.due_at && Date.parse(card.due_at) < now.getTime());
  const load = new Map<string, number>();
  for (const receipt of receipts) load.set(receipt.actor.display_name, (load.get(receipt.actor.display_name) ?? 0) + 1);
  const caught = receipts.filter(receipt => receipt.outcome === "held" || receipt.outcome === "declined" || receipt.outcome === "escalated");
  return {
    period,
    scope: groups.size === 1 ? [...groups][0] : "The desk",
    decisions: decided.length,
    medianMinutes: median(minutes),
    escalations: receipts.filter(receipt => receipt.outcome === "escalated").length,
    misses: finishedLate.size + openOverdue.filter(card => !finishedLate.has(card.id)).length,
    load: [...load].map(([name, actions]) => ({ name, actions })).sort((a, b) => b.actions - a.actions).slice(0, 5),
    risks: caught.slice(-5).map(receipt => ({ at: receipt.at, title: cards.get(receipt.card_id)?.title ?? receipt.card_id, what: receipt.summary })),
    waiting: waiting.map(card => ({ title: card.title, due_at: card.due_at, urgent: card.priority === "urgent" })),
  };
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const tenths = (value: number) => String(Math.round(value * 10) / 10);

/** A span of minutes as people say it: "45 min", "2.5 h", "2.6 days". */
function span(minutes: number, { long = false } = {}) {
  if (minutes < 90) return long ? plural(minutes, "minute") : `${minutes} min`;
  if (minutes < 48 * 60) return long ? `${tenths(minutes / 60)} hours` : `${tenths(minutes / 60)} h`;
  return `${tenths(minutes / 1440)} days`;
}

/** "due 18:00 UTC" today, "due 3 Dec 09:15 UTC" on another day, and overdue once it has passed. */
function dueLine(dueAt: string, now: Date) {
  const due = new Date(dueAt);
  const day = due.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)
    ? "" : `${due.getUTCDate()} ${due.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })} `;
  const when = `due ${day}${clock(dueAt)}`;
  return due.getTime() < now.getTime() ? `⏰ overdue, ${when}` : when;
}

/** "Support this week: 4 decisions, median 12 min, 1 escalation, 0 misses". */
export function headline(facts: BriefFacts) {
  const median = facts.medianMinutes === null ? "no median yet" : `median ${span(facts.medianMinutes)}`;
  return `${facts.scope} ${PERIOD_WORDS[facts.period]}: ${plural(facts.decisions, "decision")}, ${median}, ${plural(facts.escalations, "escalation")}, ${facts.misses === 1 ? "1 miss" : `${facts.misses} misses`}`;
}

/** The paragraph with no model. */
export function templateNarrative(facts: BriefFacts) {
  const lead = facts.load[0];
  return [
    `${facts.scope} made ${plural(facts.decisions, "decision")} ${PERIOD_WORDS[facts.period]}`
      + (facts.medianMinutes === null ? "." : `, with a median of ${span(facts.medianMinutes, { long: true })} from arrival to decision.`),
    facts.escalations ? `${plural(facts.escalations, "card")} went up for another view.` : "Nothing needed escalating.",
    facts.misses ? `${plural(facts.misses, "deadline")} slipped.` : "No deadline slipped.",
    lead ? `${lead.name} carried the most, with ${plural(lead.actions, "action")}.` : "",
    facts.waiting.length ? `${plural(facts.waiting.length, "decision")} now wait${facts.waiting.length === 1 ? "s" : ""} on you.` : "Nothing waits on you.",
  ].filter(Boolean).join(" ");
}

export type NarrativeWriter = (instructions: string, prompt: string) => Promise<string>;

/** The deployment's model: Claude when hosted (decision 74); locally only with `STEVE_BRIEF_MODEL=chatgpt`. */
export async function modelWriter(): Promise<NarrativeWriter | null> {
  const setting = process.env.STEVE_BRIEF_MODEL?.trim().toLowerCase();
  if (setting === "off") return null;
  if (!process.env.VERCEL && setting !== "chatgpt") return null;
  const { generateText } = await import("ai");
  const model = process.env.VERCEL
    ? (await import("eve/models/anthropic")).anthropic("claude-sonnet-5-5")
    : (await import("eve/models/openai")).chatgpt();
  return async (instructions, prompt) =>
    (await generateText({ model, instructions, prompt, abortSignal: AbortSignal.timeout(25_000) })).text;
}

/** A short paragraph for the canvas: the model's, or the template's. Never throws. */
export async function narrate(facts: BriefFacts, writer?: NarrativeWriter | null): Promise<{ text: string; by: "model" | "template" }> {
  const fallback = { text: templateNarrative(facts), by: "template" as const };
  if (!writer) return fallback;
  // Numbers and people's names only: no card text reaches the model.
  const numbers = {
    // Decision 97: the median as the headline says it, so the paragraph can't read "3,795 minutes".
    period: PERIOD_WORDS[facts.period], scope: facts.scope, decisions: facts.decisions,
    median_time_to_decide: facts.medianMinutes === null ? null : span(facts.medianMinutes, { long: true }),
    escalations: facts.escalations, misses: facts.misses, load: facts.load,
    risks_caught: facts.risks.length, waiting_on_reader: facts.waiting.length, waiting_urgent: facts.waiting.filter(card => card.urgent).length,
    waiting_overdue: facts.waiting.filter(card => card.due_at && Date.parse(card.due_at) < Date.now()).length,
  };
  try {
    const text = (await writer(
      "You write a three-sentence brief for a busy executive about their team's decisions. Plain, warm, factual. "
        + "Use only the numbers and names given. No headings, no lists, no advice you can't support, no invented facts.",
      JSON.stringify(numbers),
    )).replace(/\s+/g, " ").trim();
    return text ? { text: text.slice(0, 900), by: "model" } : fallback;
  } catch {
    return fallback;
  }
}

/** The brief canvas. Typed text from the desk is escaped. */
export function drawBrief(facts: BriefFacts, narrative: string, now: Date): string {
  const lines = [
    `# 📰 ${escapeCanvas(headline(facts))}`, "",
    `_${escapeCanvas(narrative)}_`, "",
    "## Who carried the load", "",
    ...(facts.load.length ? facts.load.map(({ name, actions }) => `- ${escapeCanvas(name)}: ${plural(actions, "action")}`) : ["Nobody acted in this period."]), "",
    "## Risks caught before anything went out", "",
    ...(facts.risks.length ? facts.risks.map(risk => `- ${clock(risk.at)} · **${escapeCanvas(risk.title)}** · ${escapeCanvas(withoutClock(risk.what))}`) : ["None in this period."]), "",
    "## Waiting on you", "",
    ...(facts.waiting.length ? facts.waiting.map(card => `- ${card.urgent ? "🔴 " : ""}**${escapeCanvas(card.title)}**${card.due_at ? ` · ${dueLine(card.due_at, now)}` : ""}`) : ["Nothing. Even St. Eve takes the afternoon off."]), "",
  ];
  if (facts.results?.length) {
    lines.push("## How it landed", "",
      ...facts.results.map(({ title, result }) => `- **${escapeCanvas(title)}** · ${escapeCanvas(resultLine(result))}`), "");
  }
  if (facts.desk) {
    lines.push("## The desk now", "", `${facts.desk.waiting} waiting · ${facts.desk.urgent} urgent · ${facts.desk.awaiting_approval} for a second approval · ${facts.desk.held} on hold`, "");
  }
  lines.push("---", "", `_Filed by Steve. Blessed by St. Eve. ${now.toISOString().slice(0, 16).replace("T", " ")} UTC. The desk keeps the record; this is a copy, for you only._`);
  return lines.join("\n");
}

export type BriefOutcome =
  | { kind: "created"; url: string; headline: string; by: "model" | "template" }
  | { kind: "problem"; message: string; problem?: { code?: string } };

/** Build one person's brief and share it with them, read-only. */
export async function buildBrief(
  slack: Pick<SlackHandle, "request">,
  { actor, userId, teamId, period }: { actor: string; userId: string; teamId: string; period: Period },
  { now = new Date(), writer }: { now?: Date; writer?: NarrativeWriter | null } = {},
): Promise<BriefOutcome> {
  let receipts: Receipt[];
  let waiting: CardSummary[];
  try {
    ({ receipts } = await desk.listReceipts(actor, new Date(now.getTime() - PERIOD_DAYS[period] * DAY)));
    ({ cards: waiting } = await desk.listWaiting(actor));
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    const known = problem?.code === "unknown_actor" || problem?.code === "refused";
    return { kind: "problem", message: known ? problem.message : "Steve could not reach the desk.", problem };
  }
  const cards = new Map<string, Card>();
  for (const cardId of new Set(receipts.map(receipt => receipt.card_id))) {
    try {
      cards.set(cardId, await desk.getCard(actor, cardId));
    } catch {
      // Out of view now: its receipts still count, without its title or times.
    }
  }
  const facts = briefFacts(period, receipts, cards, waiting, now);
  // Decision 91: how each decision in the period landed, as this person may see it.
  const results: NonNullable<BriefFacts["results"]> = [];
  for (const cardId of new Set(receipts.filter(receipt => receipt.action === "decide" && receipt.outcome === "done").map(receipt => receipt.card_id))) {
    const result = await resultsAs(actor, cardId).catch(() => null);
    if (result) results.push({ title: cards.get(cardId)?.title || cardId, result });
  }
  if (results.length) facts.results = results;
  const report = (await deskRooms())?.find(room => room.kind === "report" && room.counts);
  if (report?.counts) facts.desk = report.counts;
  const narrative = await narrate(facts, writer === undefined ? await modelWriter().catch(() => null) : writer);
  try {
    const created = await slack.request("canvases.create", {
      title: `Brief · ${PERIOD_WORDS[period]} · ${now.toISOString().slice(0, 10)}`,
      document_content: { type: "markdown", markdown: drawBrief(facts, narrative.text, now) },
    });
    const canvasId = typeof created.canvas_id === "string" ? created.canvas_id : undefined;
    if (!created.ok || !canvasId) return { kind: "problem", message: "Steve could not make the brief's canvas." };
    const shared = await slack.request("canvases.access.set", { canvas_id: canvasId, access_level: "read", user_ids: [userId] });
    if (!shared.ok) return { kind: "problem", message: "Steve made the brief but could not share it with you." };
    return { kind: "created", url: canvasLink(teamId, canvasId), headline: headline(facts), by: narrative.by };
  } catch {
    return { kind: "problem", message: "Steve could not make the brief's canvas." };
  }
}

export function drawBriefMessage(outcome: Extract<BriefOutcome, { kind: "created" }>): Drawn {
  const text = `📰 *${escapeSlack(outcome.headline)}.* <${outcome.url}|Read the brief>. Only you can open it.`;
  return { blocks: [{ type: "section", text: { type: "mrkdwn", text } }], fallbackText: outcome.headline };
}

/** Monday's brief covers the week; the other weekdays, the day. */
export const scheduledPeriod = (now: Date): Period => now.getUTCDay() === 1 ? "week" : "day";

/** The schedule: a brief by DM to each executive the desk names in Steve's workspace. Never throws. */
export async function sendBriefs(request: Request, { now = new Date(), period = scheduledPeriod(now), writer }: { now?: Date; period?: Period; writer?: NarrativeWriter | null } = {}) {
  let execs: string[];
  try {
    ({ execs } = await desk.listExecs());
  } catch {
    console.warn("Briefs", { outcome: "desk_unavailable" });
    return { sent: 0, failed: 0 };
  }
  let teamId = "";
  try {
    const me = await request("auth.test", {});
    teamId = typeof me.team_id === "string" ? me.team_id : "";
  } catch {
    // Without the workspace, nobody here can be matched.
  }
  let sent = 0;
  let failed = 0;
  for (const actor of execs) {
    const [platform, team, userId] = actor.split(":");
    if (platform !== "slack" || team !== teamId || !userId) continue;
    const outcome = await buildBrief({ request }, { actor, userId, teamId, period }, { now, writer });
    if (outcome.kind === "created" && await sendToDm({ request }, userId, drawBriefMessage(outcome))) sent++;
    else failed++;
  }
  console.info("Briefs", { period, sent, failed });
  return { sent, failed };
}
