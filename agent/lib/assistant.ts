/**
 * Slack's assistant panel (decision 81).
 *
 * When a person opens Steve in the side panel, Slack sends
 * `assistant_thread_started`. Steve asks the desk what waits for that person,
 * titles the panel with the count, and offers four suggested prompts. No model
 * runs here; a prompt the person picks arrives as a direct message, and the
 * conversation lane answers it.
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

/** `assistant_thread_started`: title the panel and suggest prompts. */
export async function handleAssistantThread(ctx: SlackInboundEventContext) {
  const { event } = ctx.envelope;
  if (event.type !== "assistant_thread_started") return false;
  const thread = (event as { assistant_thread?: ThreadStart }).assistant_thread ?? {};
  const { user_id: userId, channel_id: channelId, thread_ts: threadTs } = thread;
  if (typeof userId !== "string" || typeof channelId !== "string" || typeof threadTs !== "string") return true;
  let cards: { priority: string }[] | undefined;
  try {
    cards = (await desk.listWaiting(actorFromSlack(ctx.envelope.team_id, userId))).cards;
  } catch {
    cards = undefined; // A person the desk doesn't know, or the desk is down: the prompts still help.
  }
  const result = await ctx.slack.request("assistant.threads.setSuggestedPrompts", {
    channel_id: channelId, thread_ts: threadTs, title: panelTitle(cards), prompts: ASSISTANT_PROMPTS,
  }).catch(() => ({ ok: false }));
  console.info("Assistant panel", { prompts: result.ok === true });
  return true;
}
