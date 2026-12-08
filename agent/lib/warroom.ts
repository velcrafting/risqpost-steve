/**
 * Decision 86: war-room mode. When the desk flags a crisis, or a manager the
 * desk names asks with `/steve warroom [group]`, Steve opens a dated private
 * channel, invites the desk's responders, an executive and the managers, puts
 * the crisis cards in as room cards, and keeps an incident canvas: roles, the
 * cards and a timeline from the desk's own activity. The topic says since when
 * the room is live; the canvas shows how long (decision 98). **Stand down** (managers only) turns the canvas into
 * an incident review and archives the channel.
 *
 * Steve keeps nothing: he finds a war room again by its channel name, and its
 * start time is the channel's own creation time.
 */
import type { SlackHandle, SlackInteractionAction, SlackInteractionContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { canvasPerson, clock, topicText, CANVAS_FOOTER, escapeCanvas, userOf, withoutClock, writeChannelCanvas } from "./canvas.ts";
import { drawRefusal, escapeSlack, toSlackMessage, type Drawn } from "./cards.ts";
import { sharedReceipts } from "./command-center.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Card, Person, Receipt, Signal, WarRoom } from "./desk-types.ts";
import { call, cardAs, channelMembers, whoAmI, type Me } from "./room-slack.ts";
import { placeCard } from "./rooms.ts";
import { respondVia } from "./slack-post.ts";

type Request = SlackHandle["request"];

export const WARROOM_PURPOSE = "Under the protection of St. Eve, patron saint of bad mornings.";
export const WARROOM_ACTIONS = { standDown: "steve.warroom.stand_down" } as const;
const PREFIX = "warroom-";

/** "warroom-<slug>-<yyyymmdd>", from the desk's slug and the UTC day. */
export function warRoomName(slug: string, now: Date) {
  const safe = slug.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "desk";
  return `${PREFIX}${safe}-${now.toISOString().slice(0, 10).replace(/-/g, "")}`;
}

const slugOf = (name: string) => /^warroom-(.+)-\d{8}(?:-\d+)?$/.exec(name)?.[1];

/** Decision 95: a room reopened the same day is "<name>-2", "-3"… */
const REOPEN_LIMIT = 9;

/** "00:42" from whole minutes. */
export function elapsed(minutes: number) {
  const whole = Math.max(0, Math.floor(minutes));
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

/** The running clock, for the canvas: "🔴 Live · 00:42 in". */
export const liveClock = (startedAt: number, now: Date) => `🔴 Live · ${elapsed((now.getTime() - startedAt) / 60_000)} in`;

/**
 * Decision 98: the topic, "🔴 Live since 14:02 UTC". It does not change while
 * the room is live, since Slack shows a line in the channel each time a topic is set.
 * The channel's name carries the day.
 */
export const liveTopic = (startedAt: number) => `🔴 Live since ${clock(new Date(startedAt).toISOString())}`;

export async function deskWarRooms(): Promise<WarRoom[] | null> {
  try {
    return (await desk.listWarRooms()).warrooms ?? [];
  } catch (error) {
    if (error instanceof DeskProblem && error.status === 404) return [];
    return null;
  }
}

type Channel = { id: string; name: string; archived: boolean };

/** Steve's private channels whose names start with "warroom-", archived ones too when asked. */
async function warRoomChannels(request: Request, { archived = false } = {}): Promise<Channel[]> {
  const found: Channel[] = [];
  let cursor = "";
  do {
    const page = await call(request, "conversations.list", {
      types: "private_channel", exclude_archived: !archived, limit: 200, ...(cursor && { cursor }),
    });
    if (!page.ok) throw new Error(`Slack did not list channels: ${page.error ?? "unknown"}`);
    for (const channel of (page.channels as { id: string; name: string; is_archived?: boolean }[] | undefined) ?? []) {
      if (channel.name.startsWith(PREFIX)) found.push({ id: channel.id, name: channel.name, archived: channel.is_archived === true });
    }
    cursor = (page.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "";
  } while (cursor);
  return found;
}

async function channelInfo(request: Request, channel: string) {
  const info = await call(request, "conversations.info", { channel });
  const found = info.channel as { created?: number; topic?: { value?: string }; is_archived?: boolean } | undefined;
  return { createdAt: (found?.created ?? 0) * 1000, topic: found?.topic?.value ?? "", archived: found?.is_archived === true };
}

/** What the war room's canvas is drawn from. */
type Incident = {
  room: WarRoom; cards: { id: string; card: Card | null }[]; timeline: Receipt[]; startedAt: number;
  /** The desk's name for each actor it names anywhere here, so the canvas can show people without mentioning them. */
  names?: Map<string, string>;
};

/** Names for actors, from what the desk already said: the war room's people (0.16.0), receipts and the cards' people. */
function deskNames(room: WarRoom, cards: Incident["cards"], timeline: Receipt[]): Map<string, string> {
  const names = new Map<string, string>();
  const note = (actor: string, name: string | undefined) => {
    if (name?.trim() && !names.has(actor)) names.set(actor, name.trim());
  };
  const people = [
    ...(room.people ?? []),
    ...timeline.flatMap(receipt => [receipt.actor, ...(receipt.next ? [receipt.next] : [])]),
    ...cards.flatMap(({ card }) => card?.waiting_on ? [card.waiting_on] : []),
  ];
  for (const person of people) for (const actor of person.actors ?? []) note(actor, person.display_name);
  return names;
}

async function gather(request: Request, room: WarRoom, channel: string, me: Me, startedAt: number): Promise<Incident> {
  const people = (await channelMembers(request, channel)).filter(id => id !== me.userId).map(id => actorFromSlack(me.teamId, id));
  const cards: Incident["cards"] = [];
  for (const id of room.card_ids) {
    let shown: Card | null = null;
    let everyone = people.length > 0;
    for (const actor of people) {
      const card = await cardAs(actor, id);
      if (card) shown ??= card;
      else everyone = false;
    }
    cards.push({ id, card: everyone ? shown : null });
  }
  // The timeline: what happened on cards everyone here may see, since the room opened.
  const timeline = (await sharedReceipts(people, new Date(startedAt)))
    .filter(receipt => cards.some(entry => entry.id === receipt.card_id && entry.card) || room.card_ids.length === 0)
    .sort((a, b) => a.at.localeCompare(b.at));
  return { room, cards, timeline, startedAt, names: deskNames(room, cards, timeline) };
}

const since = (at: string, startedAt: number) => `+${elapsed((Date.parse(at) - startedAt) / 60_000)}`;
const actedBy = (timeline: Receipt[], actor: string) => timeline.find(receipt => receipt.actor.actors?.includes(actor));

/** A role, by name as plain text: the canvas is rewritten on every refresh, and a mention would ping them each time. */
function roleLine(label: string, actor: string | undefined, timeline: Receipt[], teamId: string, names: Map<string, string> = new Map()) {
  if (!actor) return `- [ ] ${label}: nobody named by the desk`;
  const acted = actedBy(timeline, actor);
  const name = escapeCanvas(names.get(actor) ?? "")
    || (userOf(teamId, actor) ? "a member of this channel" : "someone outside this workspace");
  return `- [${acted ? "x" : " "}] ${label}: ${name}${acted ? ` · acted ${clock(acted.at)}` : ""}`;
}

function cardLines(incident: Incident) {
  if (!incident.cards.length) return ["No crisis cards on the desk now."];
  return incident.cards.map(({ id, card }) => card
    ? `- ${card.priority === "urgent" ? "🔴 " : ""}**${escapeCanvas(card.title) || "Decision"}** · ${card.state === "done" ? "done" : `waiting on ${canvasPerson(card.waiting_on)}`}`
    : `- 🔒 A crisis card not everyone here may see (${escapeCanvas(id)})`);
}

function timelineLines(incident: Incident) {
  return [
    `- ${clock(new Date(incident.startedAt).toISOString())} (+00:00) · War room opened`,
    ...incident.timeline.map(receipt => `- ${clock(receipt.at)} (${since(receipt.at, incident.startedAt)}) · ${escapeCanvas(withoutClock(receipt.summary))}`),
  ];
}

const BARS = "▁▂▃▄▅▆▇█";

/** Decision 92: a series as one line of bars, such as "▁▁▁▂▂▄█". */
export function sparkline(series: number[]) {
  if (!series.length) return "";
  const low = Math.min(...series);
  const span = Math.max(Math.max(...series) - low, 1);
  return series.map(value => BARS[Math.round((value - low) / span * (BARS.length - 1))]).join("");
}

const thousands = (value: number) => value.toLocaleString("en-US");

/** "Mentions: 1,120 in 30m, +522% on the usual 180". */
export function signalLine(signal: Signal) {
  const sign = signal.delta_percent >= 0 ? "+" : "";
  return `${signal.label}: ${thousands(signal.current)} in ${signal.window_minutes}m, ${sign}${signal.delta_percent}% on the usual ${thousands(signal.baseline)}`;
}

/** Decision 92: the spike, drawn for the canvas: the numbers, a bar chart of the series, and the desk's samples. */
export function drawSignal(signal: Signal): string[] {
  const peak = Math.max(...signal.series, 1);
  const rows = signal.series.map((value, index) => {
    const ago = signal.series.length - 1 - index;
    const when = ago ? `−${ago * signal.window_minutes}m` : "Now";
    return `| ${when} | ${thousands(value)} | ${"█".repeat(Math.max(1, Math.round(value / peak * 20)))} |`;
  });
  return [
    "## 📈 Listening spike", "",
    `**${escapeCanvas(signalLine(signal))}** · ${sparkline(signal.series)}`, "",
    `| Window | ${escapeCanvas(signal.metric) || "Count"} | |`, "|---|---|---|", ...rows, "",
    ...(signal.samples.length ? ["What people are saying, as the desk picked it:", "",
      ...signal.samples.slice(0, 5).map(sample => `> ${escapeCanvas(sample.text)} — _${escapeCanvas(sample.author)}_`), ""] : []),
  ];
}

/** The live incident canvas. */
export function drawIncident(incident: Incident, teamId: string, now: Date): string {
  const { room, timeline } = incident;
  const roles = [
    roleLine("Incident lead", room.managers[0], timeline, teamId, incident.names),
    ...room.responders.map(actor => roleLine("Responder", actor, timeline, teamId, incident.names)),
    roleLine("Executive", room.execs[0], timeline, teamId, incident.names),
  ];
  // Slack shows the tab's title, "War room · group", above the canvas: no heading of Steve's own.
  return [
    `> **${liveClock(incident.startedAt, now)}.** ${incident.cards.length} crisis card${incident.cards.length === 1 ? "" : "s"} · ${timeline.length} action${timeline.length === 1 ? "" : "s"} so far`, "",
    `_${WARROOM_PURPOSE}_`, "",
    ...(room.signal ? drawSignal(room.signal) : []),
    "## Roles", "", ...roles, "",
    "## Crisis cards", "", ...cardLines(incident), "",
    "## Timeline", "", ...timelineLines(incident), "",
    "---", "", `_${CANVAS_FOOTER} Updated ${clock(now.toISOString())}. Decisions are made in each person's DM; the desk keeps the record._`,
  ].join("\n");
}

function who(person: Person) {
  return canvasPerson(person);
}

/** What Stand down leaves behind: the review. */
export function drawReview(incident: Incident, stoodDownBy: string, teamId: string, now: Date): string {
  const { room, timeline, startedAt } = incident;
  const first = timeline[0];
  const decisions = timeline.filter(receipt => receipt.action === "decide" || receipt.outcome === "declined" || receipt.outcome === "skipped");
  const counts = new Map<string, { person: Person; actions: number }>();
  for (const receipt of timeline) {
    const entry = counts.get(receipt.actor.id) ?? { person: receipt.actor, actions: 0 };
    entry.actions++;
    counts.set(receipt.actor.id, entry);
  }
  return [
    `# ✅ Incident review · ${escapeCanvas(room.group)}`, "",
    `> **Stood down** at ${clock(now.toISOString())} by ![](@${stoodDownBy}), after ${elapsed((now.getTime() - startedAt) / 60_000)}.`, "",
    "## Summary", "",
    `- Opened: ${clock(new Date(startedAt).toISOString())}`,
    `- Time to first response: ${first ? `${elapsed((Date.parse(first.at) - startedAt) / 60_000)} (${escapeCanvas(first.actor.display_name)})` : "no action was taken"}`,
    `- Actions: ${timeline.length} · Decisions: ${decisions.length}`, "",
    "## Decisions", "",
    ...(decisions.length ? decisions.map(receipt => `- ${clock(receipt.at)} · ${escapeCanvas(withoutClock(receipt.summary))}`) : ["No decision was made in the war room."]), "",
    "## Who acted", "",
    ...(counts.size ? [...counts.values()].sort((a, b) => b.actions - a.actions)
      .map(({ person, actions }) => `- ${who(person)}: ${actions} action${actions === 1 ? "" : "s"}`) : ["Nobody acted."]), "",
    "## Crisis cards", "", ...cardLines(incident), "",
    "## Timeline", "", ...timelineLines(incident), `- ${clock(now.toISOString())} (+${elapsed((now.getTime() - startedAt) / 60_000)}) · Stood down`, "",
    "---", "", `_${CANVAS_FOOTER} The desk keeps the record; this is a copy._`,
  ].join("\n");
}

/** The war room's first message. Once stood down, it says so and loses its button. */
export function introMessage(room: WarRoom, stoodDown?: { by: string; at: Date }): Drawn {
  const text = `🚨 *War room for ${escapeSlack(room.group)}.* ${escapeSlack(WARROOM_PURPOSE)}\n`
    + "The crisis cards follow. Each person decides in their own DM: *Open in my DM*. The canvas keeps the roles and the timeline.";
  if (stoodDown) {
    return {
      blocks: [
        { type: "section", text: { type: "mrkdwn", text } },
        { type: "context", elements: [{ type: "mrkdwn", text: `✅ Stood down by <@${stoodDown.by}> at ${clock(stoodDown.at.toISOString())}. The review is in the canvas.` }] },
      ] as Drawn["blocks"],
      fallbackText: `War room for ${room.group}, stood down.`,
    };
  }
  return {
    blocks: [
      { type: "section", text: { type: "mrkdwn", text } },
      { type: "actions", elements: [{
        type: "button", action_id: WARROOM_ACTIONS.standDown, style: "danger", text: { type: "plain_text", text: "Stand down" },
        value: room.id,
        confirm: {
          title: { type: "plain_text", text: "Stand down?" },
          text: { type: "plain_text", text: "Steve turns the canvas into the incident review and archives this channel. Only a manager the desk names can do this." },
          confirm: { type: "plain_text", text: "Stand down" }, deny: { type: "plain_text", text: "Not yet" },
        },
      }] },
    ] as Drawn["blocks"],
    fallbackText: `War room for ${room.group}.`,
  };
}

/** Rewrite the incident canvas and the live topic. Never throws. */
export async function refreshWarRoom(request: Request, room: WarRoom, channel: string, me: Me, now = new Date()) {
  try {
    const { createdAt, topic, archived } = await channelInfo(request, channel);
    if (archived) return "archived";
    const startedAt = createdAt || now.getTime();
    const incident = await gather(request, room, channel, me, startedAt);
    const written = await writeChannelCanvas(request, channel, `War room · ${room.group}`, drawIncident(incident, me.teamId, now));
    const next = liveTopic(startedAt);
    // Each topic change shows in the channel, so it is set only when it differs.
    if (topicText(topic) !== next) await call(request, "conversations.setTopic", { channel, topic: next });
    return "problem" in written ? "failed" : "refreshed";
  } catch {
    return "failed";
  }
}

export type OpenResult = { kind: "opened" | "already"; channel: string } | { kind: "problem"; message: string };

/** Open the war room for a group, or find today's. Invites only add people. */
export async function openWarRoom(request: Request, room: WarRoom, me: Me, { opener, now = new Date(), reopen = false }: { opener?: string; now?: Date; reopen?: boolean } = {}): Promise<OpenResult> {
  const name = warRoomName(room.slug, now);
  const open = (await warRoomChannels(request)).find(channel => slugOf(channel.name) === slugOf(name));
  let channel = open?.id;
  const kind = channel ? "already" : "opened";
  if (!channel) {
    let created = await call(request, "conversations.create", { name, is_private: true });
    // Decision 95: a spike may reopen a room stood down today, under a numbered name.
    for (let n = 2; reopen && created.error === "name_taken" && n <= REOPEN_LIMIT; n++) {
      created = await call(request, "conversations.create", { name: `${name}-${n}`, is_private: true });
    }
    const id = (created.channel as { id?: string } | undefined)?.id;
    if (!created.ok || !id) {
      return { kind: "problem", message: created.error === "name_taken"
        ? `#${name} already exists without Steve, or was stood down today. Invite Steve to it, or open one tomorrow.`
        : "Slack did not create the war room." };
    }
    channel = id;
    await call(request, "conversations.setPurpose", { channel, purpose: WARROOM_PURPOSE });
  }
  const present = new Set(await channelMembers(request, channel));
  const wanted = [...new Set([...room.managers, ...room.responders, ...room.execs, ...(opener ? [opener] : [])])];
  for (const actor of wanted) {
    const user = userOf(me.teamId, actor);
    if (!user || present.has(user)) continue;
    const invited = await call(request, "conversations.invite", { channel, users: user });
    if (invited.ok) present.add(user);
  }
  if (kind === "opened") await call(request, "chat.postMessage", { channel, ...toSlackMessage(introMessage(room)) });
  // The crisis cards, as room cards: whole only if everyone here may see them.
  for (const cardId of room.card_ids) {
    await placeCard(request, { id: `warroom-${room.id}` }, channel, cardId, me, now).catch(() => "failed");
  }
  await refreshWarRoom(request, room, channel, me, now);
  console.info("War room", { room: room.id, outcome: kind });
  return { kind, channel };
}

/**
 * Decision 97: where each war room stands in Slack, for the executive's Home
 * tab. "open" if a room for the group is live; "stood_down" if today's room was
 * archived and none is live. A group with no room today is left out.
 */
export async function warRoomStates(request: Request, rooms: WarRoom[], now = new Date()): Promise<Map<string, "open" | "stood_down">> {
  const states = new Map<string, "open" | "stood_down">();
  if (!rooms.length) return states;
  const channels = await warRoomChannels(request, { archived: true });
  for (const room of rooms) {
    const today = warRoomName(room.slug, now);
    const mine = channels.filter(channel => slugOf(channel.name) === slugOf(today));
    if (mine.some(channel => !channel.archived)) states.set(room.id, "open");
    else if (mine.some(channel => channel.name === today || channel.name.startsWith(`${today}-`))) states.set(room.id, "stood_down");
  }
  return states;
}

/**
 * After a change, on the digest run and on the pulse: open a war room for each
 * crisis the desk flags that has none today, and keep open ones current.
 * Never throws.
 */
export async function syncWarRooms(request: Request, now = new Date()) {
  try {
    const rooms = await deskWarRooms();
    if (!rooms?.length) return [];
    const me = await whoAmI(request);
    const channels = await warRoomChannels(request, { archived: true });
    const outcomes: string[] = [];
    for (const room of rooms) {
      const mine = channels.filter(channel => slugOf(channel.name) === slugOf(warRoomName(room.slug, now)));
      const live = mine.find(channel => !channel.archived);
      if (live) outcomes.push(await refreshWarRoom(request, room, live.id, me, now));
      // A war room stood down today stays down until tomorrow, even if the desk still flags the crisis.
      else if (room.crisis && !mine.some(channel => channel.name === warRoomName(room.slug, now))) {
        outcomes.push((await openWarRoom(request, room, me, { now })).kind);
      }
    }
    if (outcomes.length) console.info("War rooms", { outcomes });
    return outcomes;
  } catch {
    console.warn("War rooms", { outcome: "failed" });
    return [];
  }
}

/** Decision 92: the spike's message in the war room. */
export function drawSpikeMessage(signal: Signal): Drawn {
  const quotes = signal.samples.slice(0, 3).map(sample => `>${escapeSlack(sample.text)} — _${escapeSlack(sample.author)}_`);
  return {
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `📈 *Listening spike.* ${escapeSlack(signalLine(signal))}
\`${sparkline(signal.series)}\`` } },
      ...(quotes.length ? [{ type: "section", text: { type: "mrkdwn", text: quotes.join("\n") } }] : []),
      { type: "context", elements: [{ type: "mrkdwn", text: "The crisis card follows. The canvas has the chart. St. Eve is on her second coffee." }] },
    ] as Drawn["blocks"],
    fallbackText: `Listening spike: ${signalLine(signal)}`,
  };
}

/**
 * Decision 92: listening saw a spike. Open the war room (the desk has flagged
 * or made its crisis card), keep its canvas current with the chart, and say
 * so in the channel. Never throws.
 */
export async function announceSpike(request: Request, warroomId: string, now = new Date()) {
  try {
    const room = (await deskWarRooms())?.find(entry => entry.id === warroomId);
    if (!room) {
      console.warn("Listening spike", { room: warroomId, outcome: "unknown" });
      return "unknown";
    }
    const me = await whoAmI(request);
    const opened = await openWarRoom(request, room, me, { now, reopen: true });
    if (opened.kind === "problem") {
      // Most often today's room was already stood down: one war room per group a day.
      console.warn("Listening spike", { room: room.id, outcome: "failed", reason: opened.message });
      return "failed";
    }
    if (room.signal) await call(request, "chat.postMessage", { channel: opened.channel, ...toSlackMessage(drawSpikeMessage(room.signal)) });
    console.info("Listening spike", { room: room.id, outcome: opened.kind });
    return opened.kind;
  } catch {
    console.warn("Listening spike", { outcome: "failed" });
    return "failed";
  }
}

/** Pick the war room a command names: by id, slug or group, or the only one, or the only crisis. */
export function pickWarRoom(rooms: WarRoom[], typed: string): WarRoom | undefined {
  const wanted = typed.trim().toLowerCase();
  if (wanted) return rooms.find(room => [room.id, room.slug, room.group].some(value => value.toLowerCase() === wanted));
  if (rooms.length === 1) return rooms[0];
  const crises = rooms.filter(room => room.crisis);
  return crises.length === 1 ? crises[0] : undefined;
}

const note = (mrkdwn: string): Drawn => ({ blocks: [{ type: "section", text: { type: "mrkdwn", text: mrkdwn } }], fallbackText: mrkdwn });

/** `/steve warroom [group]`, for a manager the desk names. */
export async function warRoomCommand(request: Request, actor: string, typed: string, now = new Date()): Promise<Drawn> {
  const rooms = await deskWarRooms();
  if (rooms === null) return drawRefusal("Steve could not reach the desk.");
  if (!rooms.length) return note("This desk runs no war rooms.");
  const room = pickWarRoom(rooms, typed);
  if (!room) {
    return note(`Name the group: ${rooms.map(room => `\`/steve warroom ${escapeSlack(room.slug)}\` (${escapeSlack(room.group)}${room.crisis ? ", crisis now" : ""})`).join(", ")}.`);
  }
  if (!room.managers.includes(actor)) return drawRefusal("Only a manager the desk names can open a war room.");
  const result = await openWarRoom(request, room, await whoAmI(request), { opener: actor, now });
  if (result.kind === "problem") return drawRefusal(result.message);
  return note(result.kind === "opened"
    ? `🚨 War room open: <#${result.channel}>. Steve invited the desk's responders and an executive.`
    : `The war room is already open: <#${result.channel}>.`);
}

/** Stand down: managers only. The canvas becomes the review, then the channel is archived. */
export async function standDown(request: Request, roomId: string, channel: string, userId: string, now = new Date(), introTs?: string): Promise<Drawn | null> {
  const rooms = await deskWarRooms();
  const room = rooms?.find(entry => entry.id === roomId);
  if (!room) return drawRefusal("Steve could not find this war room on the desk.");
  const me = await whoAmI(request);
  if (!room.managers.includes(actorFromSlack(me.teamId, userId))) return drawRefusal("Only a manager the desk names can stand the war room down.");
  const { createdAt } = await channelInfo(request, channel);
  const incident = await gather(request, room, channel, me, createdAt || now.getTime());
  // The review takes the war room's own canvas, as the Stand down dialog says.
  const written = await writeChannelCanvas(request, channel, `Incident review · ${room.group}`, drawReview(incident, userId, me.teamId, now), { find: `War room · ${room.group}` });
  if ("problem" in written) return drawRefusal("Steve could not write the review, so the war room stays open. Try again.");
  await call(request, "conversations.setTopic", { channel, topic: `✅ Stood down · ${elapsed((now.getTime() - (createdAt || now.getTime())) / 60_000)}` });
  await call(request, "chat.postMessage", { channel, text: `✅ <@${userId}> stood the war room down. The review is in the canvas. Steve archives this channel now.` });
  // The intro loses its Stand down button; an archived channel can't be edited, so this goes first.
  if (introTs) await call(request, "chat.update", { channel, ts: introTs, ...toSlackMessage(introMessage(room, { by: userId, at: now })) });
  const archived = await call(request, "conversations.archive", { channel });
  console.info("War room", { room: room.id, outcome: archived.ok ? "stood_down" : "archive_failed" });
  return archived.ok ? null : drawRefusal("Steve wrote the review but could not archive the channel.");
}

/** The Stand down click. Returns `true` when the click was this button. */
export async function handleWarRoomAction(action: SlackInteractionAction, { slack }: SlackInteractionContext): Promise<boolean> {
  if (action.actionId !== WARROOM_ACTIONS.standDown) return false;
  let refusal: Drawn | null;
  try {
    refusal = await standDown(slack.request, action.value ?? "", slack.channelId, action.user.id, new Date(), action.messageTs);
  } catch {
    refusal = drawRefusal("Steve could not stand the war room down. Try again.");
  }
  if (refusal) await respondVia(action.responseUrl, refusal);
  return true;
}
