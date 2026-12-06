/**
 * Decision 88: Steve's HQ. A public lobby channel, #steve-hq, whose canvas is a
 * directory of the desk's rooms (what each is for, how many are in it, its live
 * status), with **Request to join** per room: the desk decides who may join.
 * Each room gets the same bookmarks, a live topic line, and a welcome DM for
 * each person who joins, tailored to what the desk says they are there for.
 *
 * Slack has no API for sidebar sections, so Steve can't group the rooms there.
 */
import type { SlackHandle, SlackInboundEventContext, SlackInteractionAction, SlackInteractionContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { canvasLink, CANVAS_FOOTER, clock, escapeCanvas, writeChannelCanvas } from "./canvas.ts";
import { drawRefusal, escapeSlack, toSlackMessage, type Drawn } from "./cards.ts";
import { refreshCommandCenters, STATUS_LABELS, type CenterResult } from "./command-center.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Room } from "./desk-types.ts";
import { dmLink } from "./home.ts";
import { call, deskRooms, roomChannels, userIn, whoAmI } from "./room-slack.ts";
import { respondVia, sendToDm } from "./slack-post.ts";

type Request = SlackHandle["request"];

export const HUB_NAME = "steve-hq";
export const HUB_PURPOSE = "Steve's HQ: every room on this desk, and a way in. The desk decides who joins. Blessed by St. Eve.";
export const HUB_ACTIONS = { join: "steve.hub.join" } as const;
const KIND_LABELS: Record<Room["kind"], string> = { topic: "Topic", escalations: "Escalations", report: "Report" };

/** The hub, a public channel, found by name. */
export async function findHub(request: Request): Promise<string | undefined> {
  let cursor = "";
  do {
    const page = await call(request, "conversations.list", {
      types: "public_channel", exclude_archived: true, limit: 200, ...(cursor && { cursor }),
    });
    if (!page.ok) return undefined;
    const found = ((page.channels as { id: string; name: string }[] | undefined) ?? []).find(channel => channel.name === HUB_NAME);
    if (found) return found.id;
    cursor = (page.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "";
  } while (cursor);
  return undefined;
}

async function memberCount(request: Request, channel: string) {
  const info = await call(request, "conversations.info", { channel, include_num_members: true });
  const count = (info.channel as { num_members?: number } | undefined)?.num_members;
  // Steve is a member of every room; he isn't counted.
  return typeof count === "number" ? Math.max(0, count - 1) : undefined;
}

type DirectoryRow = { room: Room; channel?: string; members?: number; center?: CenterResult };

/** The hub's canvas: the directory. */
export function drawDirectory(rows: DirectoryRow[], now: Date): string {
  const live = rows.filter(row => row.channel);
  const hot = live.filter(row => row.center?.status === "hot").length;
  // Slack shows the tab's title, "Steve HQ", above the canvas: no heading of Steve's own.
  const lines = [
    `> **${live.length} room${live.length === 1 ? "" : "s"} live${hot ? ` · ${hot} hot` : ""}.** Ask to join a room with **Request to join** in this channel. The desk decides.`, "",
    "## Rooms", "",
    "| Room | What it's for | Kind | People | Now |", "|---|---|---|---|---|",
  ];
  for (const { room, channel, members, center } of rows) {
    const where = channel ? `![](#${channel})` : `#${escapeCanvas(room.name)} (not set up)`;
    const now = !channel ? "—"
      : room.kind === "report" ? "📊 Numbers"
      : center?.status ? `${STATUS_LABELS[center.status]} · ${center.waiting ?? 0} waiting` : "—";
    lines.push(`| ${where} | ${escapeCanvas(room.purpose).replace(/\|/g, "\\|") || "—"} | ${KIND_LABELS[room.kind]} | ${members ?? "—"} | ${now} |`);
  }
  lines.push("", "## How it works", "",
    "- Each room shows cards to everyone in it only when the desk lets all of them see the card; otherwise the row is locked.",
    "- Nobody decides in a room: **Open in my DM** takes a card to you, as you.",
    "- Each room's canvas is its command center. `/steve brief` gives you the numbers; `/steve log` your record.",
    "", "---", "", `_${CANVAS_FOOTER} Updated ${clock(now.toISOString())}._`);
  return lines.join("\n");
}

/** Rewrite the hub's canvas, if the hub exists, from the rooms' latest command centers. Never throws. */
export async function refreshHub(request: Request, centers: CenterResult[], now = new Date()) {
  try {
    const hub = await findHub(request);
    if (!hub) return "no_hub";
    const rooms = await deskRooms();
    if (!rooms) return "failed";
    const channels = await roomChannels(request);
    const rows: DirectoryRow[] = [];
    for (const room of rooms) {
      const channel = channels.get(room.name);
      rows.push({ room, channel, members: channel ? await memberCount(request, channel) : undefined, center: centers.find(center => center.room.id === room.id) });
    }
    const written = await writeChannelCanvas(request, hub, "Steve HQ", drawDirectory(rows, now));
    return "problem" in written ? "failed" : "refreshed";
  } catch {
    return "failed";
  }
}

/** The join buttons: one per room that is set up. */
export function drawJoinMessage(rooms: { room: Room; channel?: string }[]): Drawn {
  const blocks: unknown[] = [{ type: "section", text: { type: "mrkdwn", text: "*Rooms you can ask to join.* The desk decides; if it says yes, Steve adds you." } }];
  for (const { room, channel } of rooms.filter(entry => entry.channel)) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `*#${escapeSlack(room.name)}* · ${KIND_LABELS[room.kind]}\n${escapeSlack(room.purpose)}` },
      accessory: { type: "button", action_id: HUB_ACTIONS.join, text: { type: "plain_text", text: "Request to join" }, value: room.id },
    });
  }
  return { blocks: blocks.slice(0, 50) as Drawn["blocks"], fallbackText: "Rooms you can ask to join." };
}

type Bookmark = { title: string; link: string; emoji: string };

/** The same bookmarks in a channel: add what is missing, fix a link that changed. Steve reads only bookmarks. */
export async function ensureBookmarks(request: Request, channel: string, wanted: Bookmark[]) {
  const listed = await call(request, "bookmarks.list", { channel_id: channel });
  const have = listed.ok ? (listed.bookmarks as { id: string; title: string; link?: string }[] | undefined) ?? [] : [];
  let changed = 0;
  for (const bookmark of wanted) {
    const found = have.find(entry => entry.title === bookmark.title);
    if (found && found.link === bookmark.link) continue;
    const done = found
      ? await call(request, "bookmarks.edit", { channel_id: channel, bookmark_id: found.id, link: bookmark.link })
      : await call(request, "bookmarks.add", { channel_id: channel, title: bookmark.title, type: "link", link: bookmark.link, emoji: bookmark.emoji });
    if (done.ok) changed++;
  }
  return changed;
}

export function roomBookmarks(teamId: string, appId: string | undefined, { canvasId, hub }: { canvasId?: string; hub?: string }): Bookmark[] {
  const steve = dmLink(teamId, appId, undefined);
  return [
    ...(steve ? [{ title: "My queue", link: steve, emoji: ":inbox_tray:" }] : []),
    ...(canvasId ? [{ title: "Command center", link: canvasLink(teamId, canvasId), emoji: ":satellite_antenna:" }] : []),
    ...(steve ? [
      { title: "Log · /steve log", link: steve, emoji: ":receipt:" },
      { title: "Brief · /steve brief", link: steve, emoji: ":newspaper:" },
    ] : []),
    ...(hub ? [{ title: "Steve HQ", link: `https://slack.com/app_redirect?channel=${hub}&team=${teamId}`, emoji: ":house:" }] : []),
  ];
}

const note = (mrkdwn: string): Drawn => ({ blocks: [{ type: "section", text: { type: "mrkdwn", text: mrkdwn } }], fallbackText: mrkdwn });

export const JOIN_BOOKMARK = "Request to join";

/** The message ts in a Slack permalink: ".../archives/C1/p1796300000000001" → "1796300000.000001". */
export function permalinkTs(link: string | undefined) {
  const found = /\/p(\d{10})(\d{6})(?:[?#]|$)/.exec(link ?? "");
  return found ? `${found[1]}.${found[2]}` : undefined;
}

/**
 * Send the join list to the hub once, then redraw it where it is. The hub
 * bookmarks the list, so Steve finds it again from Slack and keeps no record.
 */
export async function placeJoinMessage(request: Request, hub: string, drawn: Drawn) {
  const listed = await call(request, "bookmarks.list", { channel_id: hub });
  const marks = listed.ok ? (listed.bookmarks as { title: string; link?: string }[] | undefined) ?? [] : [];
  const ts = permalinkTs(marks.find(mark => mark.title === JOIN_BOOKMARK)?.link);
  if (ts && (await call(request, "chat.update", { channel: hub, ts, ...toSlackMessage(drawn) })).ok) return "updated";
  const sent = await call(request, "chat.postMessage", { channel: hub, ...toSlackMessage(drawn) });
  if (!sent.ok || typeof sent.ts !== "string") return "failed";
  const link = await call(request, "chat.getPermalink", { channel: hub, message_ts: sent.ts });
  if (link.ok && typeof link.permalink === "string") {
    await ensureBookmarks(request, hub, [{ title: JOIN_BOOKMARK, link: link.permalink, emoji: ":door:" }]);
  }
  return "sent";
}

/** `/steve hub`: make or refresh Steve's HQ. For a person the desk names as a room manager. */
export async function hubCommand(request: Request, actor: string, now = new Date()): Promise<Drawn> {
  const rooms = await deskRooms();
  if (rooms === null) return drawRefusal("Steve could not reach the desk.");
  if (!rooms.length) return note("This desk has no rooms, so there is no HQ to make.");
  if (!rooms.some(room => room.managers.includes(actor))) return drawRefusal("Only someone the desk names as a room manager can set up Steve's HQ.");
  const me = await whoAmI(request);
  let hub = await findHub(request);
  const created = !hub;
  if (!hub) {
    const made = await call(request, "conversations.create", { name: HUB_NAME, is_private: false });
    hub = (made.channel as { id?: string } | undefined)?.id;
    if (!made.ok || !hub) {
      return drawRefusal(made.error === "name_taken" ? `A channel named #${HUB_NAME} already exists without Steve. Add Steve to it, or rename it.` : "Slack did not create the HQ.");
    }
    await call(request, "conversations.setPurpose", { channel: hub, purpose: HUB_PURPOSE });
  }
  // Everyone the desk lists in any room is invited to the lobby.
  const people = [...new Set(rooms.flatMap(room => [...room.members, ...room.managers]).flatMap(entry => userIn(me.teamId, entry) ?? []))];
  for (const user of people) await call(request, "conversations.invite", { channel: hub, users: user });
  const centers = await refreshCommandCenters(request, now, { topic: true });
  await refreshHub(request, centers, now);
  const channels = await roomChannels(request);
  const appId = process.env.SLACK_APP_ID;
  let bookmarked = 0;
  for (const center of centers) {
    bookmarked += await ensureBookmarks(request, center.channel, roomBookmarks(me.teamId, appId, { canvasId: center.canvasId, hub }));
  }
  const joins = await placeJoinMessage(request, hub, drawJoinMessage(rooms.map(room => ({ room, channel: channels.get(room.name) }))));
  console.info("Hub", { created, rooms: centers.length, bookmarked, joins });
  return note(`🏠 Steve's HQ is ${created ? "ready" : "up to date"}: <#${hub}>. ${centers.length} room${centers.length === 1 ? "" : "s"} in its directory.`);
}

/** The Request to join click: the desk decides, and Steve invites on its yes. */
export async function handleHubAction(action: SlackInteractionAction, { slack }: SlackInteractionContext): Promise<boolean> {
  if (action.actionId !== HUB_ACTIONS.join) return false;
  const roomId = action.value ?? "";
  let reply: Drawn;
  try {
    const actor = actorFromSlack(slack.teamId, action.user.id);
    const answer = await desk.requestRoomJoin(actor, roomId, `join:${roomId}:${action.user.id}`);
    const rooms = await deskRooms();
    const room = rooms?.find(entry => entry.id === roomId);
    const channel = room ? (await roomChannels(slack.request)).get(room.name) : undefined;
    if (answer.outcome === "pending" || !channel) {
      reply = note(escapeSlack(answer.message ?? "The desk has your request. Steve adds you when it says yes."));
    } else {
      const invited = await call(slack.request, "conversations.invite", { channel, users: action.user.id });
      reply = invited.ok || invited.error === "already_in_channel"
        ? note(`✅ You're in <#${channel}>.${answer.message ? ` ${escapeSlack(answer.message)}` : ""}`)
        : drawRefusal("The desk said yes, but Steve could not add you. Ask a room manager.");
    }
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    reply = drawRefusal(problem && problem.code !== "invalid_request" ? problem.message : "Steve could not reach the desk. Try again.");
  }
  await respondVia(action.responseUrl, reply);
  return true;
}

/** A role-tailored welcome by DM when someone joins a room. */
export function drawWelcome(room: Room, channel: string, role: "manager" | "executive" | "member", waiting: number): Drawn {
  const lines = [`👋 *Welcome to <#${channel}>.* ${escapeSlack(room.purpose)}`];
  if (role === "manager") lines.push("You manage this room. `/steve rooms` sets the rooms up again, and the room's canvas is its command center.");
  else if (role === "executive") lines.push("You're here as an executive. The command center canvas shows the status at a glance; `/steve brief` gives you the numbers.");
  else lines.push("Cards for this room show up here. You decide each one in your DM with Steve: *Open in my DM*.");
  lines.push(waiting ? `${waiting} of this room's cards ${waiting === 1 ? "waits" : "wait"} on you now.` : "Nothing in this room waits on you now.");
  return { blocks: [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } }], fallbackText: `Welcome to the room.` };
}

/** `member_joined_channel` in one of the desk's rooms: a welcome DM. Returns `true` when the event was one. */
export async function handleMemberJoined(ctx: SlackInboundEventContext): Promise<boolean> {
  const event = ctx.envelope.event as { type?: string; user?: unknown; channel?: unknown };
  if (event.type !== "member_joined_channel" || typeof event.user !== "string" || typeof event.channel !== "string") return false;
  const user = event.user;
  const channel = event.channel;
  try {
    const info = await call(ctx.slack.request, "conversations.info", { channel });
    const name = (info.channel as { name?: string } | undefined)?.name;
    const room = (await deskRooms())?.find(entry => entry.name === name);
    if (!room) return true;
    const me = await whoAmI(ctx.slack.request);
    if (user === me.userId) return true;
    const actor = actorFromSlack(ctx.envelope.team_id ?? me.teamId, user);
    const execs = await desk.listExecs().then(answer => answer.execs, () => [] as string[]);
    const role = room.managers.includes(actor) ? "manager" : execs.includes(actor) ? "executive" : "member";
    const waiting = await desk.listWaiting(actor).then(answer => answer.cards.filter(card => room.card_ids.includes(card.id)).length, () => 0);
    const sent = await sendToDm(ctx.slack, user, drawWelcome(room, channel, role, waiting));
    console.info("Room welcome", { room: room.id, role, sent: Boolean(sent) });
  } catch {
    console.warn("Room welcome", { outcome: "failed" });
  }
  return true;
}
