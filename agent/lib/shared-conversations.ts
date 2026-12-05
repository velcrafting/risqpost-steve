/**
 * Channel-first, without leaking. In a channel or group DM, everyone present
 * reads Steve's answer, and channel membership is not a desk role. So Steve
 * answers there with counts and status only, with no model turn, and sends the
 * cards themselves to the person's DM.
 */
import type { SlackContext, SlackMessage } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { drawDigest, localTime, type Drawn } from "./cards.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { CardSummary } from "./desk-types.ts";
import { sendInThread, sendPrivately, sendToDm } from "./slack-post.ts";

function note(mrkdwn: string, fallbackText: string): Drawn {
  return { blocks: [{ type: "section", text: { type: "mrkdwn", text: mrkdwn } }], fallbackText };
}

/** What the shared conversation sees: a count, urgency and the oldest deadline. No titles, no items. */
export function drawSharedStatus(userId: string, cards: CardSummary[], delivered: boolean, now: Date): Drawn {
  const who = `<@${userId}>`;
  if (!cards.length) return note(`${who} nothing is waiting for you.`, "Nothing is waiting for you.");
  const urgent = cards.filter(card => card.priority === "urgent").length;
  const dues = cards.flatMap(card => card.due_at ? [card.due_at] : []).toSorted((a, b) => Date.parse(a) - Date.parse(b));
  const parts = [`${cards.length} waiting for you${urgent ? `, ${urgent} urgent` : ""}.`];
  if (dues[0]) parts.push(`The oldest ${Date.parse(dues[0]) > now.getTime() ? "is" : "was"} due ${localTime(dues[0])}.`);
  parts.push(delivered ? "Sent to your DM." : "I couldn't open a DM with you; message me directly.");
  return note(`${who} ${parts.join(" ")}`, `${cards.length} waiting for you.`);
}

/** The mention hook for shared conversations. Always returns `null`: no model turn. */
export async function answerSharedMention(ctx: SlackContext, message: SlackMessage, now = new Date()): Promise<null> {
  const userId = message.author?.userId;
  if (!userId || message.author?.isBot) return null;
  const threadTs = message.threadTs ?? message.ts;
  const tell = (text: string) => sendPrivately(ctx.slack, userId, note(text, text));

  let actor: string;
  try {
    actor = actorFromSlack(ctx.slack.teamId, userId);
  } catch {
    await tell("Steve could not verify your Slack identity.");
    return null;
  }

  let cards: CardSummary[];
  try {
    ({ cards } = await desk.listWaiting(actor));
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    const known = problem?.code === "unknown_actor" || problem?.code === "refused";
    await tell(known ? problem.message.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      : "Steve could not reach the desk.");
    return null;
  }

  let delivered = false;
  if (cards.length) {
    const urgent = cards.filter(card => card.priority === "urgent").length;
    const digest = { actor, waiting: cards.length, urgent };
    delivered = Boolean(await sendToDm(ctx.slack, userId, drawDigest(digest, cards, now, { pin: true })));
  }
  await sendInThread(ctx.slack, threadTs, drawSharedStatus(userId, cards, delivered, now));
  console.info("Shared mention", { waiting: cards.length, delivered });
  return null;
}
