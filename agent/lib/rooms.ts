/**
 * Decision 80: rooms, Steve's channel hub. The desk says which rooms exist, who
 * belongs in each and which cards go there. Steve creates each room as a private
 * channel when a manager asks, invites the desk's members, and puts the cards in.
 *
 * A card goes into a room whole only when the desk shows it to every person in
 * the channel, read from Slack's own member list. Otherwise the room gets a
 * locked line. Nobody decides in a room: Open sends the card to the person's DM.
 */
import type { SlackHandle, SlackInteractionAction, SlackInteractionContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { drawCard, drawLockedCard, drawRefusal, drawRoomReport, escapeSlack, toSlackMessage, type Drawn } from "./cards.ts";
import { addPlace, readTrail, removePlace, setPlaceOwner, type Place } from "./card-trail.ts";
import { userOf } from "./canvas.ts";
import type { Card, Room } from "./desk-types.ts";
import { refreshCommandCenter, refreshCommandCenters } from "./command-center.ts";
import { refreshHub } from "./hub.ts";
import { respondVia } from "./slack-post.ts";
import { call, cardAs, channelMembers, deskRooms as listRooms, roomChannels, userIn, whoAmI, type Me } from "./room-slack.ts";

export { cardAs, channelMembers, roomChannels, whoAmI } from "./room-slack.ts";

type Request = SlackHandle["request"];

export const ROOM_ACTIONS = {
  /** On the private `/steve rooms` reply: create, invite and fill the clicker's rooms. */
  setup: "steve.rooms.setup",
} as const;

/** A trail place drawn for a room rather than for one person. */
export const ROOM_ACTOR = "room:";
export const isRoomPlace = (place: Pick<Place, "actor">) => place.actor.startsWith(ROOM_ACTOR);

const KIND_LABELS: Record<Room["kind"], string> = { topic: "Topic", escalations: "Escalations", report: "Report" };

/**
 * What a room may see of a card: the card, if the desk shows it to every
 * person in the channel; otherwise only that it exists. `seen` is the card as
 * any one of them sees it, for its version and state.
 */
export async function roomView(request: Request, channel: string, cardId: string, me: { userId: string; teamId: string }) {
  const people = (await channelMembers(request, channel)).filter(id => id !== me.userId);
  let seen: Card | null = null;
  let everyone = people.length > 0;
  for (const userId of people) {
    const card = await cardAs(actorFromSlack(me.teamId, userId), cardId);
    if (card) seen ??= card;
    else everyone = false;
  }
  return { card: everyone ? seen : null, seen };
}

function drawForRoom(view: { card: Card | null; seen: Card | null }, cardId: string, now: Date): Drawn {
  if (view.card) return drawCard(view.card, now, { room: true });
  return drawLockedCard({ id: cardId, version: view.seen?.version ?? "0" });
}

/** The Slack user a card waits on in this workspace, or "" for nobody here. A locked card (null) names nobody. */
export function ownerOf(card: Card | null, teamId: string): string {
  if (!card || card.state === "done") return "";
  return (card.waiting_on?.actors ?? []).map(actor => userOf(teamId, actor)).find(Boolean) ?? "";
}

/**
 * The one ping that a card now waits on someone: a reply in the card's thread
 * in the room, sent only when the owner is new to this room's message. Canvases
 * name owners as plain text, so a refresh never pings anyone.
 * `known` is the owner the room was last told about; undefined for a message
 * from before Steve kept it, which is recorded without a ping.
 */
export async function alertOwner(request: Request, cardId: string, place: Pick<Place, "channel" | "ts">, owner: string, known: string | undefined) {
  if (known === owner) return "quiet";
  const fresh = known !== undefined && owner !== "";
  if (fresh) {
    const sent = await call(request, "chat.postMessage", {
      channel: place.channel, thread_ts: place.ts,
      text: `<@${owner}> this card now waits on you. Open it to act in your DM.`,
    });
    if (!sent.ok) return "failed";
  }
  await setPlaceOwner(cardId, place, owner);
  return fresh ? "alerted" : "noted";
}

/** Put one card into a room, unless it is already there. */
export async function placeCard(request: Request, room: Pick<Room, "id">, channel: string, cardId: string, me: { userId: string; teamId: string }, now: Date) {
  const trail = await readTrail(cardId, now.getTime());
  if (trail.places.some(place => place.channel === channel)) return "already";
  const view = await roomView(request, channel, cardId, me);
  const sent = await call(request, "chat.postMessage", { channel, ...toSlackMessage(drawForRoom(view, cardId, now)) });
  if (!sent.ok || typeof sent.ts !== "string") return "failed";
  const place = { channel, ts: sent.ts, actor: `${ROOM_ACTOR}${room.id}`, owner: "" };
  await addPlace(cardId, place, now.getTime());
  // A card that arrives waiting on someone is new to them: one ping, in its thread.
  await alertOwner(request, cardId, place, ownerOf(view.card, me.teamId), "").catch(() => "failed");
  return view.card ? "placed" : "locked";
}

async function fillRoom(request: Request, room: Room, channel: string, me: { userId: string; teamId: string }, now: Date) {
  const outcomes: string[] = [];
  if (room.kind === "report") {
    if (room.counts) {
      const sent = await call(request, "chat.postMessage", { channel, ...toSlackMessage(drawRoomReport(room.counts, now)) });
      outcomes.push(sent.ok ? "reported" : "failed");
    }
    return outcomes;
  }
  for (const cardId of room.card_ids) outcomes.push(await placeCard(request, room, channel, cardId, me, now).catch(() => "failed"));
  return outcomes;
}

export type RoomResult = { room: Room; channel?: string; created: boolean; invited: number; outcomes: string[]; problem?: string };

/** Create the room if Steve has no channel by its name, set its purpose, invite the desk's members, and fill it. */
export async function setUpRoom(request: Request, room: Room, channels: Map<string, string>, me: { userId: string; teamId: string }, now = new Date()): Promise<RoomResult> {
  const result: RoomResult = { room, created: false, invited: 0, outcomes: [] };
  let channel = channels.get(room.name);
  if (!channel) {
    const created = await call(request, "conversations.create", { name: room.name, is_private: true });
    const id = (created.channel as { id?: string } | undefined)?.id;
    if (!created.ok || !id) {
      result.problem = created.error === "name_taken"
        ? `A channel named #${room.name} already exists without Steve. Invite Steve to it, or rename it.`
        : `Slack did not create #${room.name}.`;
      return result;
    }
    channel = id;
    channels.set(room.name, id);
    result.created = true;
    await call(request, "conversations.setPurpose", { channel, purpose: room.purpose.slice(0, 250) });
  }
  result.channel = channel;
  // The desk's list only adds people: nobody is removed.
  const present = new Set(await channelMembers(request, channel));
  for (const actor of room.members) {
    const userId = userIn(me.teamId, actor);
    if (!userId || present.has(userId)) continue;
    const invited = await call(request, "conversations.invite", { channel, users: userId });
    if (invited.ok) {
      result.invited++;
      present.add(userId);
    }
  }
  result.outcomes = await fillRoom(request, room, channel, me, now);
  // Decision 85: the room's command center, made on set-up and kept current after.
  result.outcomes.push(`canvas_${(await refreshCommandCenter(request, room, channel, me, now, { topic: true })).outcome}`);
  return result;
}

function summarize({ room, channel, created, invited, outcomes, problem }: RoomResult) {
  if (problem) return `• ${escapeSlack(problem)}`;
  const parts = [created ? "created" : "already there"];
  if (invited) parts.push(`${invited} invited`);
  const count = (outcome: string) => outcomes.filter(value => value === outcome).length;
  if (count("placed")) parts.push(`${count("placed")} card${count("placed") === 1 ? "" : "s"} in`);
  if (count("locked")) parts.push(`${count("locked")} locked`);
  if (count("reported")) parts.push("numbers in");
  if (count("canvas_created")) parts.push("command center made");
  if (count("failed")) parts.push(`${count("failed")} failed`);
  return `• <#${channel}> (${KIND_LABELS[room.kind]}): ${parts.join(", ")}.`;
}

const note = (mrkdwn: string): Drawn => ({ blocks: [{ type: "section", text: { type: "mrkdwn", text: mrkdwn } }], fallbackText: mrkdwn });

/** `/steve rooms`: the desk's rooms, shown only to the person who asked. */
export async function describeRooms(request: Request, actor: string): Promise<Drawn> {
  const rooms = await listRooms();
  if (rooms === null) return drawRefusal("Steve could not reach the desk.");
  if (!rooms.length) return note("This desk has no rooms.");
  let channels = new Map<string, string>();
  try {
    channels = await roomChannels(request);
  } catch {
    // Without the list, every room reads as not set up yet.
  }
  const lines = rooms.map(room => {
    const where = channels.get(room.name) ? `<#${channels.get(room.name)}>` : `#${escapeSlack(room.name)} (not set up)`;
    const cards = room.kind === "report" ? "numbers" : `${room.card_ids.length} card${room.card_ids.length === 1 ? "" : "s"}`;
    return `• ${where} · ${KIND_LABELS[room.kind]} · ${room.members.length} member${room.members.length === 1 ? "" : "s"} · ${cards}\n   ${escapeSlack(room.purpose)}`;
  });
  const manages = rooms.some(room => room.managers.includes(actor));
  const blocks: unknown[] = [{ type: "section", text: { type: "mrkdwn", text: `*Rooms on this desk*\n${lines.join("\n")}` } }];
  blocks.push(manages
    ? { type: "actions", elements: [{
      type: "button", action_id: ROOM_ACTIONS.setup, style: "primary", text: { type: "plain_text", text: "Set up rooms" }, value: "setup",
      confirm: {
        title: { type: "plain_text", text: "Set up rooms?" },
        text: { type: "plain_text", text: "Steve creates the missing private channels, invites the people the desk lists, and puts each room's cards in. A card goes in whole only if everyone in the room may see it." },
        confirm: { type: "plain_text", text: "Set up" }, deny: { type: "plain_text", text: "Not yet" },
      },
    }] }
    : { type: "context", elements: [{ type: "mrkdwn", text: "Only someone the desk names as a room manager can set them up." }] });
  return { blocks: blocks as Drawn["blocks"], fallbackText: "Rooms on this desk." };
}

/** The Set up rooms click: every room the desk lets this person manage. */
export async function setUpRooms(request: Request, actor: string, now = new Date()): Promise<Drawn> {
  const rooms = await listRooms();
  if (rooms === null) return drawRefusal("Steve could not reach the desk. Nothing was set up.");
  const mine = rooms.filter(room => room.managers.includes(actor));
  if (!mine.length) return drawRefusal("The desk doesn't list you as a manager of any room.");
  const me = await whoAmI(request);
  const channels = await roomChannels(request);
  const results: RoomResult[] = [];
  for (const room of mine) {
    results.push(await setUpRoom(request, room, channels, me, now).catch(() => ({
      room, created: false, invited: 0, outcomes: [], problem: `Steve could not set up #${room.name}.`,
    })));
  }
  console.info("Rooms set up", { rooms: results.map(({ room, created, invited, outcomes, problem }) => ({ id: room.id, created, invited, outcomes, problem: Boolean(problem) })) });
  return note(`*Rooms*\n${results.map(summarize).join("\n")}`);
}

/** Decision 98: how long a hosted redraw waits for more changes to join it. A local run redraws at once. */
const REDRAW_DELAY_MS = 3000;
let queuedRedraw: Promise<void> | undefined;

/**
 * Decision 98: redraw every room's command center, topic line and the HQ soon,
 * once for a burst of changes. A change event and Steve's own click on the same
 * card share one redraw; a change while a redraw runs queues the next one, so
 * the last change is always drawn. Never throws.
 */
export function redrawRoomsSoon(request: Request): Promise<void> {
  if (queuedRedraw) return queuedRedraw;
  const delay = Number(process.env.STEVE_REDRAW_DELAY_MS ?? (process.env.VERCEL ? REDRAW_DELAY_MS : 0));
  const run = new Promise(resolve => setTimeout(resolve, Number.isFinite(delay) ? Math.max(0, delay) : REDRAW_DELAY_MS))
    .then(async () => {
      queuedRedraw = undefined;
      const now = new Date();
      await refreshHub(request, await refreshCommandCenters(request, now, { topic: true }), now);
    })
    .catch(() => { queuedRedraw = undefined; });
  queuedRedraw = run;
  return run;
}

/** Decision 98: after Steve's own write, redraw the rooms soon if the card is shown in one. Never throws. */
export async function redrawRoomsAfter(request: Request, cardId: string) {
  try {
    if ((await readTrail(cardId)).places.some(isRoomPlace)) await redrawRoomsSoon(request);
  } catch {
    // The pulse and the desk's change event still redraw the rooms.
  }
}

/**
 * After a change, or on the digest run: put newly routed cards into rooms that
 * are set up, and, on the digest run, the numbers into report rooms. Creates
 * nothing. Never throws.
 */
export async function syncRooms(request: Request, { cardId, report = false, now = new Date() }: { cardId?: string; report?: boolean; now?: Date } = {}) {
  try {
    const rooms = (await listRooms())?.filter(room => cardId ? room.card_ids.includes(cardId) : report || room.kind !== "report") ?? [];
    if (!rooms.length) return [];
    const me = await whoAmI(request);
    const channels = await roomChannels(request);
    const outcomes: string[] = [];
    for (const room of rooms) {
      const channel = channels.get(room.name);
      if (!channel) continue;
      if (cardId) outcomes.push(await placeCard(request, room, channel, cardId, me, now).catch(() => "failed"));
      else outcomes.push(...await fillRoom(request, room, channel, me, now));
    }
    if (outcomes.length) console.info("Rooms synced", { cardId, outcomes });
    // Decision 85: every set-up room's command center, since a change can take a card out of a room too.
    // Decision 88: with each room's topic line, then the hub's directory. Decision 98: once for a burst.
    await redrawRoomsSoon(request);
    return outcomes;
  } catch {
    console.warn("Rooms synced", { cardId, outcome: "failed" });
    return [];
  }
}

/** Decision 79's redraw, for a room: the visibility check runs again every time. */
export async function redrawRoomPlace(request: Request, cardId: string, place: Place, now: Date) {
  const me = await whoAmI(request);
  const view = await roomView(request, place.channel, cardId, me);
  const updated = await call(request, "chat.update", {
    channel: place.channel, ts: place.ts, ...toSlackMessage(drawForRoom(view, cardId, now)),
  }).then(r => r.ok, () => false);
  // A finished card settles and is redrawn no more. One nobody here may see stays locked until its trail expires.
  if (view.seen?.state === "done" || !updated) await removePlace(cardId, place);
  // A locked view says nothing about the owner, so the room is told nothing and the record stays.
  else if (view.card) await alertOwner(request, cardId, place, ownerOf(view.card, me.teamId), place.owner).catch(() => "failed");
  return updated ? "redrawn" : "failed";
}

/** The Set up rooms click. Returns `true` when the click was one of these buttons. */
export async function handleRoomAction(action: SlackInteractionAction, { slack }: SlackInteractionContext): Promise<boolean> {
  if (action.actionId !== ROOM_ACTIONS.setup) return false;
  let drawn: Drawn;
  try {
    drawn = await setUpRooms(slack.request, actorFromSlack(slack.teamId, action.user.id));
  } catch {
    drawn = drawRefusal("Steve could not set up the rooms. Try again.");
  }
  await respondVia(action.responseUrl, drawn, { replace: true });
  return true;
}
