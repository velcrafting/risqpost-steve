/**
 * The "What's waiting" global shortcut: the person's queue in a private
 * window, the same view as the Home tab. No model runs and no message is
 * sent. A message shortcut stays held (decision 63).
 */
import type { SlackShortcut, SlackShortcutContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import { dmLink, drawHome } from "./home.ts";

export const WAITING_SHORTCUT = "steve.waiting";

async function openDm(ctx: SlackShortcutContext, userId: string) {
  try {
    const opened = await ctx.slack.request("conversations.open", { users: userId });
    const channel = opened.channel && typeof opened.channel === "object" && "id" in opened.channel ? opened.channel.id : undefined;
    return opened.ok ? channel : undefined;
  } catch {
    return undefined;
  }
}

export async function handleShortcut(shortcut: SlackShortcut, ctx: SlackShortcutContext, now = new Date()) {
  if (shortcut.type !== "shortcut" || shortcut.callbackId !== WAITING_SHORTCUT) return false;
  const userId = shortcut.user.id;
  const teamId = shortcut.teamId ?? ctx.slack.teamId;
  let blocks: ReturnType<typeof drawHome>["blocks"];
  let actor: string | undefined;
  try {
    actor = actorFromSlack(teamId, userId);
  } catch {
    blocks = drawHome({ problem: "Steve could not verify your Slack identity." }, now).blocks;
  }
  if (actor) {
    try {
      const { cards } = await desk.listWaiting(actor);
      const link = cards.length ? dmLink(teamId, undefined, await openDm(ctx, userId)) : undefined;
      blocks = drawHome(cards, now, link).blocks;
    } catch (error) {
      const known = error instanceof DeskProblem && (error.problem.code === "unknown_actor" || error.problem.code === "refused");
      blocks = drawHome({
        problem: known ? error.problem.message : "Steve could not reach the desk. Try again in a minute.",
        unknown: error instanceof DeskProblem && error.problem.code === "unknown_actor",
      }, now).blocks;
    }
  }
  const view = {
    type: "modal",
    title: { type: "plain_text", text: "What's waiting" },
    close: { type: "plain_text", text: "Close" },
    blocks: blocks!,
  };
  const opened = await ctx.slack.request("views.open", { trigger_id: shortcut.triggerId, view }).catch(() => ({ ok: false }));
  console.info("Shortcut", { callback: WAITING_SHORTCUT, opened: opened.ok === true });
  return true;
}
