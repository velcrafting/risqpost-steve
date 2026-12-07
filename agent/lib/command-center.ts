/**
 * Decision 85: each room's command center, a channel canvas Steve keeps current.
 *
 * A status line at the top (calm, busy or hot), a table of the cards waiting in
 * the room, a checklist of today's escalations and a feed of the last 24 hours.
 * The room rule holds: a card shows in full only when the desk shows it to every
 * person in the channel; otherwise it is a locked row. The feed and the
 * checklist hold only receipts the desk shows to every person in the channel.
 *
 * Steve rewrites the whole canvas from the desk each time, so he keeps nothing.
 */
import type { SlackHandle } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { canvasPerson, clock, dayClock, topicText, CANVAS_FOOTER, escapeCanvas, relative, withoutClock, writeChannelCanvas } from "./canvas.ts";
import { readTrail } from "./card-trail.ts";
import { desk } from "./desk-client.ts";
import type { Card, CardResult, Receipt, Room } from "./desk-types.ts";
import { resultLine, resultsAs } from "./results.ts";
import { cardAs, channelMembers, deskRooms, roomChannels, whoAmI, type Me } from "./room-slack.ts";

type Request = SlackHandle["request"];

export const INBOX_ZERO = "Inbox zero. St. Eve weeps.";
const DAY = 24 * 60 * 60_000;

export type Status = "calm" | "busy" | "hot";
export const STATUS_LABELS: Record<Status, string> = { calm: "🟢 Calm", busy: "🟠 Busy", hot: "🔴 Hot" };

/** Hot: anything urgent or overdue. Busy: three or more waiting. Otherwise calm. */
/** Minutes before its due time when a waiting card reads as at risk. */
export const AT_RISK_MINUTES = 30;

/** Decision 101: a due time's dot. 🔴 overdue, 🟠 due within AT_RISK_MINUTES, 🟢 on track. */
export function dueDot(dueAt: string, now: Date): string {
  const minutes = (Date.parse(dueAt) - now.getTime()) / 60_000;
  return minutes < 0 ? "🔴" : minutes <= AT_RISK_MINUTES ? "🟠" : "🟢";
}

export function roomStatus(cards: Pick<Card, "priority" | "due_at">[], now: Date): Status {
  if (cards.some(card => card.priority === "urgent" || (card.due_at && Date.parse(card.due_at) < now.getTime()))) return "hot";
  return cards.length >= 3 ? "busy" : "calm";
}

/** One routed card as the room may see it: whole, or only that it is there. */
export type RoomRow = { id: string; card: Card | null; seen: Card | null; link?: string };

export type RoomPicture = {
  rows: RoomRow[];
  /** Receipts in the last 24 hours that every person here may see, newest first. */
  feed: Receipt[];
  /** Card titles for the feed, as every person here may see them. */
  titles: Map<string, string>;
  /** Cards from the feed that are finished now. */
  finished: Set<string>;
  /** Decision 91: how finished cards landed, where every person here may see the results. */
  results?: Map<string, CardResult>;
};

/** Receipts every one of these people may see: the desk is asked as each of them. */
export async function sharedReceipts(actors: string[], since: Date): Promise<Receipt[]> {
  if (!actors.length) return [];
  let shared: Map<string, Receipt> | undefined;
  for (const actor of actors) {
    let receipts: Receipt[];
    try {
      ({ receipts } = await desk.listReceipts(actor, since));
    } catch {
      return [];
    }
    const ids = new Set(receipts.map(receipt => receipt.id));
    shared = shared
      ? new Map([...shared].filter(([id]) => ids.has(id)))
      : new Map(receipts.map(receipt => [receipt.id, receipt]));
  }
  return [...shared!.values()].sort((a, b) => b.at.localeCompare(a.at));
}

async function permalink(request: Request, channel: string, ts: string) {
  const found = await request("chat.getPermalink", { channel, message_ts: ts }).catch(() => ({ ok: false }) as Record<string, unknown>);
  return found.ok && typeof found.permalink === "string" ? found.permalink : undefined;
}

/** What the room may see now, read from the desk as each person in the channel. */
export async function pictureRoom(request: Request, room: Pick<Room, "card_ids">, channel: string, me: Me, now: Date): Promise<RoomPicture> {
  const people = (await channelMembers(request, channel)).filter(id => id !== me.userId).map(id => actorFromSlack(me.teamId, id));
  const rows: RoomRow[] = [];
  for (const id of room.card_ids) {
    let seen: Card | null = null;
    let everyone = people.length > 0;
    for (const actor of people) {
      const card = await cardAs(actor, id);
      if (card) seen ??= card;
      else everyone = false;
    }
    const place = (await readTrail(id, now.getTime())).places.find(place => place.channel === channel);
    rows.push({ id, card: everyone ? seen : null, seen, ...(place && { link: await permalink(request, channel, place.ts) }) });
  }
  rows.sort((a, b) => Number(b.seen?.priority === "urgent") - Number(a.seen?.priority === "urgent")
    || (a.seen?.due_at ?? "9").localeCompare(b.seen?.due_at ?? "9"));

  const feed = await sharedReceipts(people, new Date(now.getTime() - DAY));
  const titles = new Map<string, string>();
  const finished = new Set<string>();
  for (const cardId of new Set(feed.map(receipt => receipt.card_id))) {
    const card = people.length ? await cardAs(people[0], cardId) : null;
    if (card) {
      titles.set(cardId, card.title.trim() || cardId);
      if (card.state === "done") finished.add(cardId);
    }
  }
  const results = new Map<string, CardResult>();
  for (const cardId of finished) {
    let shared: CardResult | null = null;
    for (const actor of people) {
      const result = await resultsAs(actor, cardId).catch(() => null);
      if (!result) {
        shared = null;
        break;
      }
      shared ??= result;
    }
    if (shared) results.set(cardId, shared);
  }
  return { rows, feed, titles, finished, results };
}

const cell = (text: string) => text.replace(/\|/g, "\\|") || "—";

/** The command center's markdown. Typed text from the desk is escaped. */
export function drawCommandCenter(room: Pick<Room, "name" | "purpose" | "kind" | "counts">, picture: RoomPicture, teamId: string, now: Date): string {
  const waiting = picture.rows.map(row => row.seen).filter((card): card is Card => Boolean(card));
  const status = roomStatus(waiting, now);
  const urgent = waiting.filter(card => card.priority === "urgent").length;
  const locked = picture.rows.filter(row => !row.card).length;
  const next = waiting.flatMap(card => card.due_at ? [card.due_at] : []).sort()[0];
  const summary = [
    `${picture.rows.length} waiting`, `${urgent} urgent`,
    ...(locked ? [`${locked} locked`] : []),
    ...(next ? [`next due ${dayClock(next, now)} (${relative(next, now)})`] : []),
  ].join(" · ");
  // Slack shows the tab's title, "Command center · #room", above the canvas: no heading of Steve's own.
  const lines = [`> **${STATUS_LABELS[status]}.** ${summary}`, ""];
  if (room.purpose.trim()) lines.push(`_${escapeCanvas(room.purpose)}_`, "");

  if (room.kind === "report" && room.counts) {
    const c = room.counts;
    lines.push("## The desk now", "", "| Waiting | Urgent | Second approval | On hold | Done |", "|---|---|---|---|---|",
      `| ${c.waiting} | ${c.urgent} | ${c.awaiting_approval} | ${c.held} | ${c.done} |`, "");
  } else {
    lines.push("## Waiting", "");
    if (!picture.rows.length) lines.push(INBOX_ZERO, "");
    else {
      lines.push("| Card | Owner | Due | In this room |", "|---|---|---|---|");
      for (const row of picture.rows) {
        const open = row.link ? `[Open](${row.link})` : "—";
        if (!row.card) {
          lines.push(`| 🔒 A card not everyone here may see | — | — | ${open} |`);
          continue;
        }
        const title = `${row.card.priority === "urgent" ? "🔴 " : ""}${row.card.held_reason ? "⏸️ " : ""}${escapeCanvas(row.card.title) || "Decision"}`;
        const due = row.card.due_at ? `${dueDot(row.card.due_at, now)} ${dayClock(row.card.due_at, now)} (${relative(row.card.due_at, now)})` : "—";
        lines.push(`| ${cell(title)} | ${canvasPerson(row.card.waiting_on, teamId)} | ${cell(due)} | ${open} |`);
      }
      lines.push("");
    }
  }

  const midnight = now.toISOString().slice(0, 10);
  const escalations = picture.feed.filter(receipt => receipt.outcome === "escalated" && receipt.at.startsWith(midnight));
  lines.push("## Today's escalations", "");
  if (!escalations.length) lines.push("No escalations today.", "");
  else {
    for (const receipt of escalations) {
      const done = picture.finished.has(receipt.card_id) ? "x" : " ";
      const title = escapeCanvas(picture.titles.get(receipt.card_id) ?? receipt.card_id);
      const to = receipt.next ? ` → ${canvasPerson(receipt.next, teamId)}` : "";
      lines.push(`- [${done}] **${title}**${to} · ${escapeCanvas(receipt.summary)}`);
    }
    lines.push("");
  }

  if (picture.results?.size) {
    lines.push("## How it landed", "");
    for (const [cardId, result] of picture.results) {
      lines.push(`- **${escapeCanvas(picture.titles.get(cardId) ?? cardId)}** · ${escapeCanvas(resultLine(result))}`);
    }
    lines.push("");
  }

  lines.push("## Last 24h", "");
  if (!picture.feed.length) lines.push("Nothing decided here in the last 24 hours.", "");
  else {
    for (const receipt of picture.feed.slice(0, 40)) {
      const title = escapeCanvas(picture.titles.get(receipt.card_id) ?? receipt.card_id);
      lines.push(`- ${clock(receipt.at)} · **${title}** · ${escapeCanvas(withoutClock(receipt.summary))}`);
    }
    lines.push("");
  }
  lines.push("---", "", `_${CANVAS_FOOTER} Updated ${clock(now.toISOString())}. The desk keeps the record; this is a copy._`);
  return lines.join("\n");
}

export type TopicLevel = "zero" | "calm" | "busy" | "hot" | "urgent";
const TOPICS: Record<TopicLevel, string> = {
  zero: "🟢 Inbox zero", calm: "🟢 Calm", busy: "🟠 Busy", hot: "🔴 Hot · overdue", urgent: "🔴 Hot · urgent waiting",
};

/**
 * Decision 88, changed by decision 98: the room's topic line names its level
 * only, such as "🔴 Hot · urgent waiting". Slack shows a line in the channel for
 * every topic change, so counts and ages live in the canvas, not the topic.
 */
export function roomTopic(picture: Pick<RoomPicture, "rows">, now: Date): string {
  return TOPICS[topicLevel(picture, now)];
}

export function topicLevel(picture: Pick<RoomPicture, "rows">, now: Date): TopicLevel {
  if (!picture.rows.length) return "zero";
  const cards = picture.rows.map(row => row.seen).filter((card): card is Card => Boolean(card));
  const status = roomStatus(cards, now);
  if (status === "hot") return cards.some(card => card.priority === "urgent") ? "urgent" : "hot";
  return status;
}

/** The level a topic line shows, in today's wording or decision 88's ("🔴 2 urgent · oldest 42m"). */
export function levelOfTopic(topic: string | undefined): TopicLevel | undefined {
  const value = topicText(topic);
  if (/^🟢 Inbox zero/.test(value)) return "zero";
  if (value.startsWith("🔴")) return /urgent/.test(value) ? "urgent" : "hot";
  if (value.startsWith("🟠")) return "busy";
  if (value.startsWith("🟢")) return "calm";
  return undefined;
}

export type CenterResult = { room: Room; channel: string; outcome: string; status?: Status; waiting?: number; canvasId?: string };

/**
 * Rewrite one room's command center, and with `topic`, its topic line when it
 * changed (each topic change shows in the channel). Never throws.
 */
export async function refreshCommandCenter(request: Request, room: Room, channel: string, me: Me, now = new Date(), { topic = false } = {}): Promise<CenterResult> {
  try {
    const picture = await pictureRoom(request, room, channel, me, now);
    const written = await writeChannelCanvas(request, channel, `Command center · #${room.name}`, drawCommandCenter(room, picture, me.teamId, now));
    if (topic && room.kind !== "report") {
      const info = await request("conversations.info", { channel }).catch(() => ({ ok: false }) as Record<string, unknown>);
      const current = (info.channel as { topic?: { value?: string } } | undefined)?.topic?.value;
      // Decision 98: only a change of level is worth the line Slack shows for a new topic.
      if (info.ok && levelOfTopic(current) !== topicLevel(picture, now)) {
        await request("conversations.setTopic", { channel, topic: roomTopic(picture, now) }).catch(() => undefined);
      }
    }
    const status = roomStatus(picture.rows.map(row => row.seen).filter((card): card is Card => Boolean(card)), now);
    if ("problem" in written) return { room, channel, outcome: "failed", status, waiting: picture.rows.length };
    return { room, channel, outcome: written.created ? "created" : "updated", status, waiting: picture.rows.length, canvasId: written.canvasId };
  } catch {
    return { room, channel, outcome: "failed" };
  }
}

/** Every set-up room's command center, for the desk's rooms. Creates no channel. Never throws. */
export async function refreshCommandCenters(request: Request, now = new Date(), { topic = false } = {}): Promise<CenterResult[]> {
  try {
    const rooms = await deskRooms();
    if (!rooms?.length) return [];
    const me = await whoAmI(request);
    const channels = await roomChannels(request);
    const results: CenterResult[] = [];
    for (const room of rooms) {
      const channel = channels.get(room.name);
      if (channel) results.push(await refreshCommandCenter(request, room, channel, me, now, { topic }));
    }
    if (results.length) console.info("Command centers", { outcomes: results.map(result => result.outcome) });
    return results;
  } catch {
    console.warn("Command centers", { outcome: "failed" });
    return [];
  }
}
