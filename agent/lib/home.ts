/**
 * The Home tab: each time a person opens Steve, their queue as the desk has it.
 *
 * eve 1.6.1 passes on only clicks that come from a message (decision 61), so
 * the Home tab has no Open buttons. One link opens the DM, where every card is.
 */
import type { SlackInboundEventContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { escapeSlack, localTime, statusLine, type SlackBlock } from "./cards.ts";
import { linkBlock } from "./link-step.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { CardSummary } from "./desk-types.ts";

const id = /^[A-Z0-9]+$/;

/** A link that opens the person's DM with Steve. */
export function dmLink(teamId: string | undefined, appId: unknown, channel: unknown): string | undefined {
  if (!teamId || !id.test(teamId)) return undefined;
  if (typeof appId === "string" && /^A[A-Z0-9]+$/.test(appId)) {
    return `https://slack.com/app_redirect?app=${appId}&team=${teamId}`;
  }
  if (typeof channel === "string" && /^D[A-Z0-9]+$/.test(channel)) {
    return `https://slack.com/app_redirect?channel=${channel}&team=${teamId}`;
  }
  return undefined;
}

export function drawHome(cards: CardSummary[] | { problem: string; unknown?: boolean }, now: Date, link?: string): { type: "home"; blocks: SlackBlock[] } {
  const blocks: SlackBlock[] = [];
  const section = (mrkdwn: string): SlackBlock => ({ type: "section", text: { type: "mrkdwn", text: mrkdwn } });
  const context = (mrkdwn: string): SlackBlock => ({ type: "context", elements: [{ type: "mrkdwn", text: mrkdwn }] });
  if (!Array.isArray(cards)) {
    blocks.push(section("*Steve*"), context(escapeSlack(cards.problem)));
    // Decision 84: a person the desk doesn't know yet can link themselves.
    const step = cards.unknown ? linkBlock() : undefined;
    if (step) blocks.push(step);
    return { type: "home", blocks };
  }
  const ordered = cards.toSorted((a, b) => Number(b.priority === "urgent") - Number(a.priority === "urgent"));
  if (!ordered.length) {
    blocks.push(section("*Nothing is waiting for you.*"), context("Even St. Eve takes the afternoon off."));
    return { type: "home", blocks };
  }
  const urgent = ordered.filter(card => card.priority === "urgent").length;
  const dues = ordered.flatMap(card => card.due_at ? [card.due_at] : []).toSorted((a, b) => Date.parse(a) - Date.parse(b));
  const summary = [urgent ? `🔴 ${urgent} urgent` : "", dues[0]
    ? `The oldest ${Date.parse(dues[0]) > now.getTime() ? "is" : "was"} due ${localTime(dues[0])}` : ""].filter(Boolean);
  blocks.push(section(`*${ordered.length} waiting for you*`));
  if (summary.length) blocks.push(context(summary.join(" · ")));
  if (link) {
    blocks.push({ type: "actions", elements: [{
      type: "button", text: { type: "plain_text", text: "Open my cards" }, url: link, style: "primary",
      action_id: "steve.home.open_dm",
    }] });
  }
  blocks.push({ type: "divider" });
  for (const card of ordered.slice(0, 20)) {
    blocks.push(
      { type: "section", text: { type: "plain_text", text: card.title.trim() ? card.title.replace(/@(channel|here|everyone)\b/gi, "@​$1") : "Decision", emoji: false } },
      context([statusLine(card.priority, card.due_at, now), ...(card.group.trim() ? [escapeSlack(card.group)] : [])].join(" · ")),
    );
  }
  if (ordered.length > 20) blocks.push(context(`${ordered.length - 20} more in your DM`));
  return { type: "home", blocks };
}

/** `app_home_opened`: publish the Home tab for the person who opened it. */
export async function handleHomeOpened(ctx: SlackInboundEventContext, now = new Date()) {
  const { event } = ctx.envelope;
  if (event.type !== "app_home_opened" || event.tab !== "home" || typeof event.user !== "string") return false;
  const userId = event.user;
  const teamId = ctx.envelope.team_id;
  let view: ReturnType<typeof drawHome>;
  try {
    const actor = actorFromSlack(teamId, userId);
    const { cards } = await desk.listWaiting(actor);
    view = drawHome(cards, now, dmLink(teamId, ctx.envelope.api_app_id, event.channel));
  } catch (error) {
    const problem = error instanceof DeskProblem && (error.problem.code === "unknown_actor" || error.problem.code === "refused")
      ? error.problem.message : "Steve could not reach the desk. Try again in a minute.";
    view = drawHome({ problem, unknown: error instanceof DeskProblem && error.problem.code === "unknown_actor" }, now);
  }
  const published = await ctx.slack.request("views.publish", { user_id: userId, view }).catch(() => ({ ok: false }));
  console.info("Home tab", { published: published.ok === true });
  return true;
}
