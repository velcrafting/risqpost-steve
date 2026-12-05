/**
 * Slack's agent panel (decision 81).
 *
 * When a person opens Steve as an agent, Slack sends `app_home_opened` for the
 * Messages tab (Slack's agent messaging), or `assistant_thread_started` in the
 * older assistant panel. Steve asks the desk what waits for that person,
 * titles the prompts with the count, and offers four suggested prompts. No
 * model runs here; a prompt the person picks arrives as a direct message, and
 * the conversation lane answers it.
 */
import type { SlackInboundEventContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { desk } from "./desk-client.ts";

export const ASSISTANT_PROMPTS = [
  { title: "What's waiting for me?", message: "What's waiting for me?" },
  { title: "My most urgent card", message: "Show me my most urgent card." },
  { title: "What is due first?", message: "Which of my cards is due first, and why does it matter?" },
  { title: "Who is Steve?", message: "Who are you, Steve?" },
] as const;

type ThreadStart = { user_id?: unknown; channel_id?: unknown; thread_ts?: unknown };

/** The panel's title, from the person's queue. */
export function panelTitle(cards: { priority: string }[] | undefined): string {
  if (!cards) return "Ask me about your decisions";
  if (!cards.length) return "Nothing is waiting for you";
  const urgent = cards.filter(card => card.priority === "urgent").length;
  return `${cards.length} waiting for you${urgent ? `, ${urgent} urgent` : ""}`;
}

/** Where the prompts go: the Messages tab (no thread), or an assistant thread. */
function promptPlace(event: Record<string, unknown>): { userId: string; channelId: string; threadTs?: string } | false | undefined {
  if (event.type === "app_home_opened") {
    if (event.tab !== "messages") return false;
    return typeof event.user === "string" && typeof event.channel === "string"
      ? { userId: event.user, channelId: event.channel } : undefined;
  }
  if (event.type !== "assistant_thread_started") return false;
  const { user_id: userId, channel_id: channelId, thread_ts: threadTs } = (event.assistant_thread ?? {}) as ThreadStart;
  return typeof userId === "string" && typeof channelId === "string" && typeof threadTs === "string"
    ? { userId, channelId, threadTs } : undefined;
}

/** Opening Steve as an agent: suggest prompts, titled with the person's queue. */
export async function handleAssistantThread(ctx: SlackInboundEventContext) {
  const place = promptPlace(ctx.envelope.event as Record<string, unknown>);
  if (place === false) return false;
  if (!place) return true;
  const { userId, channelId, threadTs } = place;
  let cards: { priority: string }[] | undefined;
  try {
    cards = (await desk.listWaiting(actorFromSlack(ctx.envelope.team_id, userId))).cards;
  } catch {
    cards = undefined; // A person the desk doesn't know, or the desk is down: the prompts still help.
  }
  const result = await ctx.slack.request("assistant.threads.setSuggestedPrompts", {
    // An agent app's call must leave out `thread_ts`, or Slack drops it silently.
    channel_id: channelId, ...(threadTs && { thread_ts: threadTs }), title: panelTitle(cards), prompts: ASSISTANT_PROMPTS,
  }).catch(() => ({ ok: false }));
  console.info("Assistant panel", { prompts: result.ok === true });
  return true;
}
