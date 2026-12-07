/**
 * The Home tab: each time a person opens Steve, their queue as the desk has it.
 *
 * eve 1.6.1 passes on only clicks that come from a message (decision 61), so
 * the Home tab has no Open buttons. One link opens the DM, where every card is.
 *
 * Decision 94: below the queue, a section for the person's role, as the desk
 * names it: an executive sees each group's status and the brief; a room manager
 * sees the team's load, what is at risk and the rooms; anyone else sees what is
 * due soon and their scheduled items. Links only, since a click on the Home tab
 * never reaches Steve.
 */
import type { SlackInboundEventContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { escapeSlack, localTime, statusLine, type SlackBlock } from "./cards.ts";
import { linkBlock } from "./link-step.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { CardSummary, Digest, Room, Schedule, WarRoom } from "./desk-types.ts";
import { userOf } from "./canvas.ts";
import { roomChannels } from "./room-slack.ts";
import { warRoomStates } from "./warroom.ts";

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

export type Role = "exec" | "manager" | "member";

/** Decision 94: the role the desk gives a person. The desk's own lists decide; Steve keeps nothing. */
export function roleOf(actor: string, { execs, rooms }: { execs: string[]; rooms: Room[] }): Role {
  if (execs.includes(actor)) return "exec";
  return rooms.some(room => room.managers.includes(actor)) ? "manager" : "member";
}

type RoleFacts = {
  actor: string; teamId: string; now: Date; link?: string;
  cards: CardSummary[]; rooms: Room[]; channels: Map<string, string>;
  digests: Digest[]; warrooms: WarRoom[]; schedule: Schedule | null;
  /** Decision 97: a war room stood down today is not called open. */
  warroomStates?: Map<string, "open" | "stood_down">;
};

const SOON = 2 * 60 * 60_000;
const section = (mrkdwn: string): SlackBlock => ({ type: "section", text: { type: "mrkdwn", text: mrkdwn } });
const context = (mrkdwn: string): SlackBlock => ({ type: "context", elements: [{ type: "mrkdwn", text: mrkdwn }] });
/** A mention where Slack can make one; else the desk's name for the person (decision 95). */
const who = (teamId: string, digest: Pick<Digest, "actor" | "display_name">) => {
  const user = userOf(teamId, digest.actor);
  return user ? `<@${user}>` : digest.display_name?.trim() ? escapeSlack(digest.display_name.trim()) : "Someone";
};
const roomLink = (room: Room, channels: Map<string, string>) => channels.get(room.name) ? `<#${channels.get(room.name)}>` : `#${escapeSlack(room.name)}`;

function roomMark(room: Room) {
  const counts = room.counts;
  if (!counts) return room.card_ids.length >= 3 ? "🟠" : "🟢";
  return counts.urgent ? "🔴" : counts.waiting >= 3 ? "🟠" : "🟢";
}

function roomLoad(room: Room) {
  if (room.counts) return ` · ${room.counts.waiting} waiting${room.counts.held ? ` · ${room.counts.held} held` : ""}`;
  return ` · ${room.card_ids.length} card${room.card_ids.length === 1 ? "" : "s"}`;
}

/** The scheduled items this person owns in the next day. */
function ownScheduled({ schedule, actor, now }: Pick<RoleFacts, "schedule" | "actor" | "now">) {
  return (schedule?.items ?? []).filter(item => item.owner === actor && item.status !== "done"
    && Date.parse(item.at) - now.getTime() <= 24 * 60 * 60_000);
}

/** Decision 94: the role section, drawn from what the desk said. */
export function drawRoleSection(role: Role, facts: RoleFacts): SlackBlock[] {
  const { teamId, now, cards, rooms, channels } = facts;
  const blocks: SlackBlock[] = [{ type: "divider" }];
  if (role === "exec") {
    blocks.push(section("*🏛️ At a glance*"));
    const stoodDown = (room: WarRoom) => facts.warroomStates?.get(room.id) === "stood_down";
    const crises = facts.warrooms.filter(room => room.crisis && !stoodDown(room));
    const lines = facts.warrooms.map(room => room.crisis
      ? `${stoodDown(room) ? "🟠" : "🔴"} *${escapeSlack(room.group)}*: crisis, war room ${stoodDown(room) ? "stood down today" : "open"}${room.signal ? ` · 📈 ${escapeSlack(room.signal.label)} +${room.signal.delta_percent}%` : ""}`
      : `🟢 *${escapeSlack(room.group)}*: calm`);
    if (facts.schedule) {
      for (const space of facts.schedule.spaces) {
        const items = facts.schedule.items.filter(item => item.space === space.id && item.status !== "done");
        if (!items.length) continue;
        const waiting = items.filter(item => item.status === "waiting").length;
        lines.push(`🗓️ *${escapeSlack(space.label)}*: ${items.length} scheduled${waiting ? `, ${waiting} waiting for approval` : ""}`);
      }
    }
    const urgent = rooms.reduce((sum, room) => sum + (room.counts?.urgent ?? 0), 0);
    if (urgent) lines.push(`🔴 ${urgent} urgent across the rooms`);
    blocks.push(section(lines.join("\n") || "Nothing to report."));
    if (facts.link) {
      blocks.push({ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Get today's brief" }, url: facts.link, action_id: "steve.home.brief" }] });
    }
    blocks.push(context(crises.length ? "The war room's canvas has the live picture." : "Run `/steve brief` in the DM for today's numbers. St. Eve has them ready."));
    return blocks;
  }
  if (role === "manager") {
    const managed = rooms.filter(room => room.managers.includes(facts.actor));
    const team = new Set(managed.flatMap(room => [...room.members, ...room.managers]));
    blocks.push(section("*🧭 Your team*"));
    const load = facts.digests.filter(digest => team.has(digest.actor) && digest.waiting).toSorted((a, b) => b.urgent - a.urgent || b.waiting - a.waiting);
    blocks.push(section(load.length
      ? load.slice(0, 10).map(digest => `${who(teamId, digest)}: ${digest.waiting} waiting${digest.urgent ? ` · 🔴 ${digest.urgent} urgent` : ""}${digest.oldest_due_at && Date.parse(digest.oldest_due_at) < now.getTime() ? " · overdue" : ""}`).join("\n")
      : "Nobody on your team has anything waiting."));
    const atRisk = facts.digests.filter(digest => team.has(digest.actor) && digest.oldest_due_at && Date.parse(digest.oldest_due_at) - now.getTime() < SOON);
    blocks.push(context(atRisk.length
      ? `⏰ Deadline risk: ${atRisk.map(digest => who(teamId, digest)).join(", ")} ${atRisk.length === 1 ? "has" : "have"} a card due within 2 hours or overdue.`
      : "⏰ No deadline at risk in the next 2 hours."));
    blocks.push(section("*Rooms*"));
    blocks.push(section(managed.map(room => `${roomMark(room)} ${roomLink(room, channels)}${roomLoad(room)}`).join("\n") || "No rooms yet. `/steve connect` sets them up."));
    return blocks;
  }
  const soon = cards.filter(card => card.due_at && Date.parse(card.due_at) - now.getTime() < SOON);
  const scheduled = ownScheduled(facts);
  if (!soon.length && !scheduled.length) return [];
  if (soon.length) {
    blocks.push(section(`*⏰ Due soon*\n${soon.slice(0, 5).map(card => `• ${escapeSlack(card.title.trim() || "Decision")} · ${statusLine(card.priority, card.due_at, now)}`).join("\n")}`));
  }
  if (scheduled.length) {
    blocks.push(section(`*🗓️ Going out in the next day*\n${scheduled.slice(0, 5).map(item => `• ${escapeSlack(item.title)} · ${escapeSlack(item.where)} · ${localTime(item.at)}${item.status === "waiting" ? " · needs approval" : ""}`).join("\n")}`));
    blocks.push(context("`/steve calendar` approves or moves them."));
  }
  return blocks;
}

/** Decision 94: everything the role section needs, read as the app and as the person. Never throws. */
async function roleBlocks(request: SlackInboundEventContext["slack"]["request"], actor: string, teamId: string, cards: CardSummary[], now: Date, link?: string) {
  try {
    const quiet = <T>(task: Promise<T>, fallback: T) => task.catch(() => fallback);
    const [rooms, execs] = await Promise.all([
      quiet(desk.listRooms().then(answer => answer.rooms), [] as Room[]),
      quiet(desk.listExecs().then(answer => answer.execs), [] as string[]),
    ]);
    const role = roleOf(actor, { execs, rooms });
    const [digests, warrooms, schedule, channels] = await Promise.all([
      role === "manager" ? quiet(desk.listDigests().then(answer => answer.digests), [] as Digest[]) : Promise.resolve([] as Digest[]),
      role === "exec" ? quiet(desk.listWarRooms().then(answer => answer.warrooms), [] as WarRoom[]) : Promise.resolve([] as WarRoom[]),
      quiet(desk.listSchedule(), null),
      role === "manager" ? quiet(roomChannels(request), new Map<string, string>()) : Promise.resolve(new Map<string, string>()),
    ]);
    const warroomStates = role === "exec" ? await quiet(warRoomStates(request, warrooms.filter(room => room.crisis), now), undefined) : undefined;
    return { role, blocks: drawRoleSection(role, { actor, teamId, now, link, cards, rooms, channels, digests, warrooms, schedule, warroomStates }) };
  } catch {
    return { role: "member" as const, blocks: [] };
  }
}

/** `app_home_opened`: publish the Home tab for the person who opened it. */
export async function handleHomeOpened(ctx: SlackInboundEventContext, now = new Date()) {
  const { event } = ctx.envelope;
  if (event.type !== "app_home_opened" || event.tab !== "home" || typeof event.user !== "string") return false;
  const userId = event.user;
  const teamId = ctx.envelope.team_id;
  let view: ReturnType<typeof drawHome>;
  let role: Role | undefined;
  try {
    const actor = actorFromSlack(teamId, userId);
    const { cards } = await desk.listWaiting(actor);
    const link = dmLink(teamId, ctx.envelope.api_app_id, event.channel);
    view = drawHome(cards, now, link);
    const extra = await roleBlocks(ctx.slack.request, actor, teamId ?? "", cards, now, link);
    view.blocks.push(...extra.blocks.slice(0, Math.max(0, 100 - view.blocks.length)));
    role = extra.role;
  } catch (error) {
    const problem = error instanceof DeskProblem && (error.problem.code === "unknown_actor" || error.problem.code === "refused")
      ? error.problem.message : "Steve could not reach the desk. Try again in a minute.";
    view = drawHome({ problem, unknown: error instanceof DeskProblem && error.problem.code === "unknown_actor" }, now);
  }
  const published = await ctx.slack.request("views.publish", { user_id: userId, view }).catch(() => ({ ok: false }));
  console.info("Home tab", { published: published.ok === true, role: role ?? "-" });
  return true;
}
