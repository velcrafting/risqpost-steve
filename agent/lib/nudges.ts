/**
 * Deadline nudges. A schedule with no model call: about an hour before a card
 * is due, its current assignee gets one direct message.
 *
 * Steve keeps no record of what he sent. Each run looks at one window of due
 * times, as wide as the time between runs, so a card falls in exactly one run.
 */
import { actorFromPrincipal } from "./actor.ts";
import { drawNudge } from "./cards.ts";
import type { desk } from "./desk-client.ts";
import type { CardSummary } from "./desk-types.ts";
import { sendDirectMessage } from "./slack-post.ts";

type NudgeDesk = Pick<typeof desk, "listDigests" | "listWaiting">;

/** How far ahead a nudge goes out. */
export const NUDGE_LEAD_MINUTES = 60;
/** Time between runs; must match the schedule's cron. */
export const NUDGE_EVERY_MINUTES = 15;

/** Cards due in (now + lead - every, now + lead]: this run's window. */
export function dueInWindow(cards: CardSummary[], now: Date) {
  const end = now.getTime() + NUDGE_LEAD_MINUTES * 60_000;
  const start = end - NUDGE_EVERY_MINUTES * 60_000;
  return cards.filter(card => {
    if (!card.due_at) return false;
    const due = Date.parse(card.due_at);
    return due > start && due <= end;
  });
}

export async function sendNudges(now: Date, deps: { desk?: NudgeDesk; slackFetch?: typeof fetch } = {}) {
  let client: NudgeDesk;
  let actors: string[];
  try {
    client = deps.desk ?? (await import("./desk-client.ts")).desk;
    actors = (await client.listDigests()).digests.map(digest => digest.actor);
  } catch {
    console.error("Could not read the digest list. Nudges sent: 0. Failed: 0.");
    return { sent: 0, failed: 0, deskUnavailable: true };
  }

  let sent = 0;
  let failed = 0;
  for (const principal of actors) {
    try {
      const actor = actorFromPrincipal(principal);
      if (!actor) throw new Error("Invalid Slack identity.");
      const { cards } = await client.listWaiting(actor);
      // Decision 75: a card on hold has nothing to do, so it earns no nudge.
      const due = dueInWindow(cards.filter(card => !card.held_reason?.trim()), now);
      if (!due.length) continue;
      await sendDirectMessage(actor.split(":")[2], drawNudge(due), deps.slackFetch);
      sent++;
    } catch {
      failed++;
    }
  }
  console.log(`Nudges sent: ${sent}. Failed: ${failed}.`);
  return { sent, failed, deskUnavailable: false };
}
