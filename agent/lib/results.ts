/**
 * Decision 91: results come back. When the desk says a decided card's results
 * are in (`card.results`), Steve tells each person who decided or followed the
 * card how it landed, in the card's own thread: "📈 How it landed". He reads
 * the results as each person, so the desk still decides who sees what. No model.
 */
import type { SlackHandle } from "eve/channels/slack";
import { escapeSlack, type Drawn } from "./cards.ts";
import { readTrail, resultsTold } from "./card-trail.ts";
import { botRequest } from "./card-follow.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { CardResult } from "./desk-types.ts";
import { toSlackMessage } from "./cards.ts";

type Request = SlackHandle["request"];

export const SENTIMENT: Record<CardResult["sentiment"], string> = { positive: "😊 Positive", mixed: "😐 Mixed", negative: "😟 Negative" };

/** "12,400". */
export const count = (value: number) => value.toLocaleString("en-US");

/** "Reach 12,400 · 860 engaged (6.9%) · 😊 Positive". */
export function resultLine(result: CardResult) {
  const rate = result.reach ? ` (${(result.engagement / result.reach * 100).toFixed(1)}%)` : "";
  return `Reach ${count(result.reach)} · ${count(result.engagement)} engaged${rate} · ${SENTIMENT[result.sentiment]}`;
}

/** The message in the card's thread. */
export function drawResults(title: string, result: CardResult): Drawn {
  const name = title.trim() ? escapeSlack(title.trim()) : "Your decision";
  const blocks: unknown[] = [
    { type: "section", text: { type: "mrkdwn", text: `📈 *How it landed* · ${name}\n${resultLine(result)}` } },
    ...(result.summary?.trim() ? [{ type: "context", elements: [{ type: "mrkdwn", text: escapeSlack(result.summary.trim()) }] }] : []),
  ];
  if (result.link && /^https:\/\//.test(result.link)) {
    blocks.push({ type: "actions", elements: [{ type: "button", action_id: "steve.results.open", text: { type: "plain_text", text: "See the results" }, url: result.link }] });
  }
  return { blocks: blocks as Drawn["blocks"], fallbackText: `How it landed: ${resultLine(result)}` };
}

/** A card's results as this person may see them, or null when there are none for them. */
export async function resultsAs(actor: string, cardId: string): Promise<CardResult | null> {
  try {
    return await desk.getCardResults(actor, cardId);
  } catch (error) {
    if (error instanceof DeskProblem && [403, 404].includes(error.status)) return null;
    throw error;
  }
}

/** Run after the desk's `card.results`: tell each watcher, once. Never throws. */
export async function deliverResults(cardId: string, request: Request = botRequest, now = new Date()) {
  const trail = await readTrail(cardId, now.getTime());
  const outcomes: string[] = [];
  for (const watcher of trail.results ?? []) {
    try {
      const result = await resultsAs(watcher.actor, cardId);
      if (!result) {
        outcomes.push("not_yet");
        continue;
      }
      const title = await desk.getCard(watcher.actor, cardId).then(card => card.title, () => "");
      const sent = await request("chat.postMessage", {
        channel: watcher.channel, thread_ts: watcher.threadTs, ...toSlackMessage(drawResults(title, result)),
      }).then(response => response.ok === true, () => false);
      if (sent) await resultsTold(cardId, watcher.actor);
      outcomes.push(sent ? "told" : "failed");
    } catch {
      outcomes.push("failed");
    }
  }
  if (outcomes.length) console.info("Card results", { cardId, outcomes });
  return outcomes;
}
