/**
 * Drawing. Desk data becomes Slack Block Kit.
 *
 * Desk text never goes into Slack mrkdwn unescaped. It goes into `rich_text`
 * elements and `plain_text` objects, which Slack shows literally, or through
 * `escapeSlack` where mrkdwn is the only option (context lines).
 */
import { CARD_ACTIONS, DIGEST_ACTIONS, encodeCardRef, encodeMoreRef, type MoreAction } from "./card-actions.ts";
import type { Card as DeskCard, CardSummary, Digest, Receipt } from "./desk-types.ts";

/** A Slack Block Kit block. */
export type SlackBlock = { type: string; [field: string]: unknown };

/** A Slack message attachment: blocks beside a colour bar. */
export interface Attachment {
  color: string;
  blocks: SlackBlock[];
}

export interface Drawn {
  blocks: SlackBlock[];
  fallbackText: string;
  /** Drawn as an embed: a colour bar beside each part. Empty clears an old embed on update. */
  attachments?: Attachment[];
}

export function escapeSlack(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/@(channel|here|everyone)\b/gi, "@​$1");
}

/** `rich_text` shows text literally; only break the broadcast words. */
function literal(text: string): string {
  return text.replace(/@(channel|here|everyone)\b/gi, "@​$1");
}

export function toSlackMessage({ blocks, fallbackText, attachments }: Drawn) {
  return { blocks, attachments: attachments ?? [], text: fallbackText, mrkdwn: false };
}

const plain = (text: string) => ({ type: "plain_text", text, emoji: true });
const section = (text: string): SlackBlock => ({ type: "section", text: { type: "plain_text", text } });
const context = (mrkdwn: string): SlackBlock => ({ type: "context", elements: [{ type: "mrkdwn", text: mrkdwn }] });
const richText = (...elements: unknown[]): SlackBlock => ({ type: "rich_text", elements });
const textRun = (text: string, style?: Record<string, boolean>) => ({ type: "text", text: literal(text), ...(style && { style }) });

/** A table cell Slack shows literally. */
const rawCell = (text: string) => ({ type: "raw_text", text });

/** A table cell with a deadline each reader sees in their own time zone. */
function dueCell(dueAt: string | null | undefined, now: Date) {
  if (!dueAt) return rawCell("No deadline");
  const date = {
    type: "date", timestamp: Math.floor(Date.parse(dueAt) / 1000),
    format: "{date_short_pretty} at {time}", fallback: utcTime(dueAt),
  };
  const overdue = Date.parse(dueAt) <= now.getTime();
  return richText({ type: "rich_text_section", elements: overdue ? [textRun("Overdue, was "), date] : [date] });
}

/** Cut a string for a Slack field with a length limit. */
function cut(text: string, max: number) {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

/** The desk's extra facts for a card, the first four, as given. */
function detailsOf(card: Pick<CardSummary, "details">) {
  return (card.details ?? []).slice(0, 4).filter(({ name, value }) => name.trim() && value.trim());
}

export function timeLeft(dueAt: string, now: Date): string {
  const delta = Date.parse(dueAt) - now.getTime();
  if (delta === 0) return "due now";
  const minutes = Math.floor(Math.abs(delta) / 60_000);
  const hours = Math.floor(minutes / 60);
  const amount = hours || minutes;
  const unit = hours ? "hour" : "minute";
  const duration = amount ? `${amount} ${unit}${amount === 1 ? "" : "s"}` : "less than a minute";
  return delta < 0 ? `overdue by ${duration}` : duration;
}

function deadline(dueAt: string, now: Date): string {
  const time = timeLeft(dueAt, now);
  return Date.parse(dueAt) > now.getTime() ? `${time} left` : time;
}

/** UTC wording for clients that can't show Slack's date token, and for notifications. */
export function utcTime(iso: string): string {
  const date = new Date(iso);
  const day = date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  const time = date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return `${day}, ${time} UTC`;
}

/**
 * A time every reader sees in their own time zone. Slack replaces the token
 * with, for example, "today at 5:00 PM". The fallback says UTC. Every converted
 * time is followed by ", in your local time" (the owner's rule).
 */
export function localTime(iso: string): string {
  const seconds = Math.floor(Date.parse(iso) / 1000);
  return `<!date^${seconds}^{date_short_pretty} at {time}|${utcTime(iso)}>, in your local time`;
}

/** One status line: urgency and the deadline. Contains no desk text. */
export function statusLine(priority: DeskCard["priority"], dueAt: string | null | undefined, now: Date): string {
  const parts: string[] = [];
  if (priority === "urgent") parts.push("🔴 Urgent");
  if (!dueAt) parts.push("No deadline");
  else if (Date.parse(dueAt) > now.getTime()) parts.push(`Due ${localTime(dueAt)}`);
  else parts.push(`Overdue, was due ${localTime(dueAt)}`);
  return parts.join(" · ");
}

function statusFallback(priority: DeskCard["priority"], dueAt: string | null | undefined, now: Date): string {
  const parts: string[] = [];
  if (priority === "urgent") parts.push("Urgent");
  if (!dueAt) parts.push("No deadline");
  else parts.push(`${Date.parse(dueAt) > now.getTime() ? "Due" : "Was due"} ${utcTime(dueAt)}`);
  return parts.join(" · ");
}

/**
 * The digest: "N waiting for you", one summary line, then each card, urgent
 * first, with Open beside it. Deadlines are in the reader's local time.
 * `pin` adds a Pin button (map P11): only a digest sent as an ordinary
 * message can be pinned, not a private one.
 */
export function drawDigest(digest: Digest, cards: CardSummary[], now: Date, { pin = false }: { pin?: boolean } = {}): Drawn {
  const title = `${digest.waiting} waiting for you`;
  const ordered = cards.toSorted((a, b) => Number(b.priority === "urgent") - Number(a.priority === "urgent"));

  let oldestDueAt: string | undefined;
  for (const { due_at } of cards) {
    if (due_at && (!oldestDueAt || Date.parse(due_at) < Date.parse(oldestDueAt))) oldestDueAt = due_at;
  }
  const dueAt = oldestDueAt ?? digest.oldest_due_at ?? undefined;
  const summary: string[] = [];
  const fallback: string[] = [title];
  if (digest.urgent > 0) {
    summary.push(`🔴 ${digest.urgent} urgent`);
    fallback.push(`${digest.urgent} urgent`);
  }
  if (dueAt) {
    const future = Date.parse(dueAt) > now.getTime();
    summary.push(`The oldest ${future ? "is due" : "was due"} ${localTime(dueAt)}`);
    fallback.push(`The oldest ${future ? "is due" : "was due"} ${utcTime(dueAt)}`);
  }

  const blocks: SlackBlock[] = [{ type: "section", text: { type: "mrkdwn", text: `*${title}*` } }];
  if (summary.length) blocks.push(context(summary.join(" · ")));
  // Slack's native table: one row per card, urgent first, the deadline as a
  // local-time date element. Open buttons sit under the table, by row number.
  const shown = ordered.slice(0, 10);
  const groups = shown.some(card => card.group.trim());
  // One column per fact the desk sends, by name, in the order first seen; three at most.
  const names: string[] = [];
  for (const card of shown) {
    for (const { name } of detailsOf(card)) if (!names.includes(name.trim()) && names.length < 3) names.push(name.trim());
  }
  const rows: unknown[][] = [[
    rawCell("#"), rawCell("Decision"), rawCell("Due, in your local time"),
    ...(groups ? [rawCell("Group")] : []), ...names.map(name => rawCell(cut(literal(name), 40))),
  ]];
  for (const [index, { title, group, priority, due_at, details, held_reason }] of shown.entries()) {
    const facts = detailsOf({ details });
    const name = `${held_reason?.trim() ? "⏸️ " : ""}${cut(title.trim() ? title : "Decision", 150)}`;
    rows.push([
      rawCell(String(index + 1)),
      richText({ type: "rich_text_section", elements: [
        textRun(priority === "urgent" ? `🔴 ${name}` : name, priority === "urgent" ? { bold: true } : undefined),
      ] }),
      dueCell(due_at, now),
      ...(groups ? [rawCell(cut(literal(group), 60))] : []),
      ...names.map(name => rawCell(cut(literal(facts.find(fact => fact.name.trim() === name)?.value.trim() ?? "—"), 80))),
    ]);
  }
  blocks.push({
    type: "table",
    column_settings: [
      { align: "right" }, { is_wrapped: true }, { is_wrapped: true },
      ...(groups ? [{ is_wrapped: true }] : []), ...names.map(() => ({ is_wrapped: true })),
    ],
    rows,
  });
  blocks.push({ type: "actions", elements: [
    ...shown.map(({ id, version }, index) => ({
      type: "button", action_id: `${CARD_ACTIONS.open}.${index + 1}`, text: plain(`Open ${index + 1}`),
      value: encodeCardRef({ cardId: id, version }), ...(index === 0 && { style: "primary" }),
    })),
    ...(pin ? [{ type: "button", action_id: DIGEST_ACTIONS.pin, text: plain("📌 Pin"), value: "pin" }] : []),
  ] });
  if (cards.length > 10) blocks.push(context(`${cards.length - 10} more`));
  return { blocks, fallbackText: fallback.join("\n") };
}

/** A deadline nudge: each card due in about an hour, with Open beside it. */
export function drawNudge(cards: CardSummary[]): Drawn {
  const blocks: SlackBlock[] = [];
  for (const { id, version, title, priority, due_at } of cards) {
    blocks.push(
      {
        type: "section",
        text: { type: "plain_text", text: literal(title.trim() ? title : "Decision"), emoji: false },
        accessory: {
          type: "button", action_id: CARD_ACTIONS.open, text: plain("Open"),
          value: encodeCardRef({ cardId: id, version }),
        },
      },
      context(`⏰ ${priority === "urgent" ? "🔴 Urgent · " : ""}Due in about an hour: ${due_at ? localTime(due_at) : "time unknown"}`),
    );
  }
  const first = cards[0];
  const fallbackText = cards.length === 1 && first.due_at
    ? `Due in about an hour: ${escapeSlack(first.title)} (${utcTime(first.due_at)})`
    : `${cards.length} cards are due in about an hour.`;
  return { blocks, fallbackText };
}

/**
 * Who the card went to. Decision 83: when the desk sent it to several people,
 * any of whom may take it, the receipt lists them all.
 */
export function nextNames(receipt: Pick<Receipt, "next" | "recipients">): string | undefined {
  const people = receipt.recipients?.length ? receipt.recipients : receipt.next ? [receipt.next] : [];
  const names = [...new Set(people.map(({ display_name: name }) => name.trim()).filter(Boolean))];
  if (!names.length) return undefined;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/** How a settled card reads for the person who settled it. */
export function settledLine(receipt: Receipt, choiceNumber?: number): string {
  const who = nextNames(receipt);
  const next = who ? ` · now with ${who}` : "";
  const approved = `Approved${choiceNumber ? " " + choiceNumber : ""} by you`;
  switch (receipt.outcome) {
    case "done": return `✅ ${approved}`;
    case "awaiting_approval": return `📨 ${approved} · sent for a second approval${next}`;
    case "held": return "⏸️ Held by you";
    case "skipped": return "⏭️ Skipped by you";
    case "escalated": return `↗️ Escalated by you${next}`;
    case "declined": return `↩️ Declined by you${next ? next.replace("now with", "back with") : ""}`;
    case "undone": return "↶ Undone by you";
  }
}

/**
 * A settled card shrinks to one line and a View receipt button. With no
 * receipt (a card opened after it was settled) the line says the state.
 */
export function drawSettled(
  card: Pick<DeskCard, "id" | "version" | "title" | "state">, line?: string,
  { undo, following = false, now = new Date() }: { undo?: Pick<Receipt, "id" | "undo_until">; following?: boolean; now?: Date } = {},
): Drawn {
  const title = card.title.trim() ? card.title : "Decision";
  const status = line ?? (card.state === "held" ? "⏸️ Held" : card.state === "done" ? "✅ Done" : "📨 With someone else");
  const text = `${status} · ${literal(title)}`;
  const blocks: SlackBlock[] = [{
    type: "section",
    text: { type: "plain_text", text: cut(text, 3000), emoji: true },
    accessory: {
      type: "button", action_id: CARD_ACTIONS.receipt, text: plain("View receipt"),
      value: encodeCardRef({ cardId: card.id, version: card.version }),
    },
  }];
  // Decision 75: the person who acted may undo it until the desk's deadline. The desk refuses a late click.
  if (undo?.undo_until && Date.parse(undo.undo_until) > now.getTime()) {
    blocks.push({ type: "actions", elements: [{
      type: "button", action_id: CARD_ACTIONS.undo, text: plain("Undo"),
      value: encodeCardRef({ cardId: card.id, version: card.version, receiptId: undo.id }),
    }] }, context(`You can undo this until ${localTime(undo.undo_until)}.`));
  }
  // Decision 79: the card moved on to someone else, and Steve follows it for this person.
  if (following) blocks.push(context("🔔 I'll tell you in this thread when it moves."));
  return { blocks, fallbackText: escapeSlack(text) };
}

/** The card's record, one line per action, shown only to the person who asked. */
export function drawActivity(receipts: Receipt[]): Drawn {
  const lines = receipts.length ? receipts.map(receipt => receipt.summary) : ["Nothing recorded yet."];
  return {
    blocks: [richText({ type: "rich_text_section", elements: [textRun("Receipt\n", { bold: true }), textRun(lines.join("\n"))] })],
    fallbackText: escapeSlack(lines.join("\n")),
  };
}

const moreLabels: Record<MoreAction, string> = {
  why: "Why it matters",
  original: "View original",
  hold: "Hold",
  skip: "Skip",
  escalate: "Escalate…",
  claim: "I'm on it",
  release: "Release",
  watch: "🔔 Watch",
};

/** The confirm dialog on an Approve button. */
function approveConfirm(number: number, text: string) {
  return {
    title: plain(`Approve choice ${number}?`),
    text: plain(cut(`“${literal(text)}”\n\nSteve files this as your decision.`, 300)),
    confirm: plain("Approve"),
    deny: plain("Not yet"),
  };
}

/** Quote desk text in mrkdwn, escaped, keeping every line inside the quote. */
function quoted(text: string) {
  return escapeSlack(text).split("\n").map(line => `> ${line}`).join("\n");
}

/** The colour bar: red when urgent, amber when it waits for a second approval, grey when it waits on someone else, green when it is yours. */
export const EMBED_COLORS = { urgent: "#E01E5A", approval: "#ECB22E", elsewhere: "#9AA0A6", ready: "#2EB67D" } as const;

function embedColor(card: DeskCard) {
  if (!card.allowed.length) return EMBED_COLORS.elsewhere;
  if (card.priority === "urgent") return EMBED_COLORS.urgent;
  if (card.state === "awaiting_approval") return EMBED_COLORS.approval;
  return EMBED_COLORS.ready;
}

/** A relative time each reader's Slack writes, such as "in 40 minutes" or "2 hours ago". */
function relative(iso: string) {
  return `<!date^${Math.floor(Date.parse(iso) / 1000)}^{ago}|${utcTime(iso)}>`;
}

/** "▰▰▰▱▱▱▱▱▱▱ 30% of the time to decide used", from when the item came in to its deadline. */
export function timeUsedBar(at: string | null | undefined, dueAt: string | null | undefined, now: Date): string | undefined {
  if (!at || !dueAt) return undefined;
  const start = Date.parse(at);
  const end = Date.parse(dueAt);
  if (!(end > start)) return undefined;
  const used = Math.min(1, Math.max(0, (now.getTime() - start) / (end - start)));
  const filled = Math.round(used * 10);
  return `${"▰".repeat(filled)}${"▱".repeat(10 - filled)} ${Math.round(used * 100)}% of the time to decide used`;
}

/** The desk's actions as buttons on the card: Edit, Why it matters, View original, Hold, Skip, Escalate…. */
function embedButtons(card: DeskCard, digestTs?: string): unknown[] {
  const ref = { cardId: card.id, version: card.version, ...(digestTs && { digestTs }) };
  const buttons: unknown[] = [];
  if (card.allowed.includes("edit")) {
    buttons.push({ type: "button", action_id: CARD_ACTIONS.edit, text: plain("Edit"), value: encodeCardRef(ref) });
  }
  const more: MoreAction[] = ["why"];
  const link = card.item.link && /^https:\/\//.test(card.item.link) ? card.item.link : undefined;
  if (link) more.push("original");
  if (card.allowed.includes("hold")) more.push("hold");
  if (card.allowed.includes("skip")) more.push("skip");
  if (card.allowed.includes("escalate") && card.escalation_reasons.length) more.push("escalate");
  if (card.allowed.includes("release")) more.push("release");
  else if (card.allowed.includes("claim")) more.push("claim");
  // Decision 79: anyone who can see the card can follow it.
  more.push("watch");
  for (const action of more) {
    buttons.push({
      type: "button",
      action_id: `${CARD_ACTIONS.more}.${action}`,
      text: plain(moreLabels[action]),
      value: encodeMoreRef({ ...ref, action }),
      ...(action === "original" && { url: link }),
      ...(action === "escalate" && { style: "danger" }),
    });
  }
  return buttons;
}

/** Decision 80: a room card's colour depends on the card alone, not on who reads it. */
function roomColor(card: DeskCard) {
  if (card.held_reason?.trim()) return EMBED_COLORS.elsewhere;
  if (card.priority === "urgent") return EMBED_COLORS.urgent;
  if (card.state === "awaiting_approval") return EMBED_COLORS.approval;
  return EMBED_COLORS.ready;
}

/** Decision 80: a room card's buttons act for whoever clicks, and only privately. */
function roomButtons(card: Pick<DeskCard, "id" | "version">): unknown[] {
  const ref = { cardId: card.id, version: card.version };
  return [
    { type: "button", action_id: CARD_ACTIONS.open, text: plain("Open in my DM"), value: encodeCardRef(ref), style: "primary" },
    { type: "button", action_id: `${CARD_ACTIONS.more}.why`, text: plain(moreLabels.why), value: encodeMoreRef({ ...ref, action: "why" }) },
  ];
}

/**
 * Decision 80: a room card that someone in the room may not see. It shows
 * nothing from the card; Open asks the desk again as the person who clicks.
 */
export function drawLockedCard(card: Pick<DeskCard, "id" | "version">): Drawn {
  return {
    blocks: [
      context("🔒 A card for this room that not everyone here may see."),
      { type: "actions", elements: [roomButtons(card)[0]] },
    ],
    fallbackText: "A card for this room. Open it in your DM.",
  };
}

/** Decision 80: the desk's numbers, for a report room. */
export function drawRoomReport(counts: { waiting: number; urgent: number; awaiting_approval: number; held: number; done: number }, now: Date): Drawn {
  const text = [
    "📊 *The desk now*",
    `• ${counts.waiting} waiting for a decision${counts.urgent ? `, ${counts.urgent} urgent` : ""}`,
    `• ${counts.awaiting_approval} waiting for a second approval`,
    `• ${counts.held} on hold`,
    `• ${counts.done} done`,
  ].join("\n");
  return {
    blocks: [{ type: "section", text: { type: "mrkdwn", text } }, context(`As of ${localTime(now.toISOString())}.`)],
    fallbackText: `The desk now: ${counts.waiting} waiting, ${counts.urgent} urgent.`,
  };
}

/**
 * What More opens, privately, under a card: the actions the card has no room
 * for. Each one names the card message, so it redraws that card.
 */
export function drawMoreMenu(card: DeskCard, cardTs: string): Drawn {
  const ref = { cardId: card.id, version: card.version, cardTs };
  const options: MoreAction[] = ["why"];
  const link = card.item.link && /^https:\/\//.test(card.item.link) ? card.item.link : undefined;
  if (link) options.push("original");
  if (card.allowed.includes("hold")) options.push("hold");
  if (card.allowed.includes("skip")) options.push("skip");
  if (card.allowed.includes("escalate") && card.escalation_reasons.length) options.push("escalate");
  if (card.allowed.includes("release")) options.push("release");
  else if (card.allowed.includes("claim")) options.push("claim");
  options.push("watch");
  return {
    blocks: [{ type: "actions", elements: options.map(action => ({
      type: "button",
      action_id: `${CARD_ACTIONS.more}.${action}`,
      text: plain(moreLabels[action]),
      value: encodeMoreRef({ ...ref, action }),
      ...(action === "original" && { url: link }),
    })) }],
    fallbackText: "More for this card.",
  };
}

/**
 * A waiting card, drawn as an embed. The first part, beside a colour bar for
 * its state: who wrote the item and when, the title and the item, a grid of
 * facts (due, group and the desk's details) and how much of the time to
 * decide is used. The second part: each answer with its own Approve, then the
 * card's other actions. Above both, one line says who the card waits on.
 * Desk text is escaped wherever Slack reads mrkdwn.
 */
export function drawCard(card: DeskCard, now: Date, { digestTs, room = false }: { digestTs?: string; room?: boolean } = {}): Drawn {
  if (card.state === "done" || card.state === "held") return drawSettled(card);
  const title = card.title.trim() ? card.title : "Decision";
  const color = room ? roomColor(card) : embedColor(card);
  // The digest the card was opened from rides on every button, so a settle can tick it.
  const ref = { cardId: card.id, version: card.version, ...(digestTs && { digestTs }) };

  const embed: SlackBlock[] = [];
  const byline: string[] = [];
  if (card.item.author?.trim()) byline.push(`*${escapeSlack(card.item.author.trim())}*`);
  if (card.item.at) byline.push(relative(card.item.at));
  if (byline.length) embed.push(context(byline.join(" · ")));
  const heading = `${card.priority === "urgent" ? "🔴 " : ""}*${escapeSlack(cut(title, 300))}*`;
  embed.push({ type: "section", text: { type: "mrkdwn", text: cut(`${heading}\n${quoted(card.item.text)}`, 3000) } });

  const due = !card.due_at ? "No deadline"
    : `${Date.parse(card.due_at) > now.getTime() ? "" : "Overdue, was "}${localTime(card.due_at)}\n${relative(card.due_at)}`;
  const fields = [`*Due*\n${due}`];
  if (card.group.trim()) fields.push(`*Group*\n${escapeSlack(cut(card.group.trim(), 80))}`);
  for (const { name, value } of detailsOf(card)) fields.push(`*${escapeSlack(name.trim())}*\n${escapeSlack(value.trim())}`);
  embed.push({ type: "section", fields: fields.slice(0, 10).map(text => ({ type: "mrkdwn", text })) });
  const bar = timeUsedBar(card.item.at, card.due_at, now);
  if (bar) embed.push(context(bar));
  if (card.history_note) embed.push(context(escapeSlack(card.history_note)));
  const claim = claimLine(card, room);
  if (claim) embed.push(context(claim));

  const answers: SlackBlock[] = [];
  // Decision 80: in a room nobody decides; each person opens the card in their own DM.
  const decide = !room && card.allowed.includes("decide");
  for (const [index, choice] of card.choices.entries()) {
    const number = index + 1;
    const name = choice.label?.trim();
    answers.push({
      type: "section",
      text: { type: "mrkdwn", text: cut(`*${number} · ${escapeSlack(name || `Answer ${number}`)}*\n${escapeSlack(choice.text)}`, 3000) },
      ...(decide && { accessory: {
        type: "button",
        // Every Approve has its own action ID: "steve.card.decide.2".
        action_id: number === 1 ? CARD_ACTIONS.decide : `${CARD_ACTIONS.decide}.${number}`,
        text: plain(`Approve ${number}`),
        value: encodeCardRef({ ...ref, choiceId: choice.id }),
        ...(index === 0 && { style: "primary" }),
        confirm: approveConfirm(number, choice.text),
      } }),
    });
  }
  const buttons = room ? roomButtons(card) : embedButtons(card, digestTs);
  if (!room && card.allowed.includes("decline")) {
    // Decision 75: the second approver may send the decision back to the person who sent it.
    buttons.unshift({
      // Decision 83: the click opens a form that asks why; that submit is the confirmation.
      type: "button", action_id: CARD_ACTIONS.decline, text: plain("Decline"), style: "danger",
      value: encodeCardRef(ref),
    });
  }
  answers.push({ type: "actions", elements: buttons });

  // A line above the embed, so Slack shows it instead of the plain-text fallback.
  const waitingOn = card.held_reason?.trim() ? `⏸️ On hold: ${escapeSlack(cut(card.held_reason.trim(), 200))}`
    : room ? (card.state === "awaiting_approval" ? "Waiting for a second approval" : "Waiting for a decision")
    : !card.allowed.length ? (card.claimed_by ? "Someone else is working on this" : "Waiting on someone else")
    : card.state === "awaiting_approval" ? "Waiting for your approval" : "Waiting for you";
  // A long embed folds behind "Show more", so the person's own claim also shows up here.
  const mine = room ? " · Open it to act in your DM" : card.claimed_by && card.allowed.includes("release") ? " · ✋ You're on it" : "";
  return {
    blocks: [context(`${card.priority === "urgent" ? "🔴 *Urgent* · " : ""}${waitingOn}${mine}`)],
    attachments: [{ color, blocks: embed }, { color, blocks: answers }],
    fallbackText: `${escapeSlack(title)}\n${statusFallback(card.priority, card.due_at, now)}`,
  };
}

/**
 * Decision 75: who is working on the card. The desk lists `release` only for
 * the person holding the claim, so that is how Steve knows it is them.
 */
function claimLine(card: DeskCard, room = false): string | undefined {
  if (!card.claimed_by) return undefined;
  const until = localTime(card.claimed_by.until);
  return !room && card.allowed.includes("release")
    ? `✋ You're working on this until ${until}.`
    : `✋ ${escapeSlack(card.claimed_by.person.display_name)} is working on this until ${until}.`;
}

/** The reason picker that "Escalate…" opens, privately, under the card. */
export function drawEscalationPicker(
  card: Pick<DeskCard, "id" | "version" | "escalation_reasons">, cardTs: string, digestTs?: string,
): Drawn {
  const ref = { cardId: card.id, version: card.version, cardTs };
  // Slack allows 150 characters in an option value; the digest rides along only when it fits.
  const optionValue = (reasonId: string) => {
    const withDigest = JSON.stringify({ ...ref, reasonId, ...(digestTs && { digestTs }) });
    return withDigest.length <= 150 ? withDigest : JSON.stringify({ ...ref, reasonId });
  };
  return {
    blocks: [
      section("Who should take this? Pick a reason."),
      { type: "actions", elements: [{
        type: "static_select",
        action_id: CARD_ACTIONS.escalate,
        placeholder: plain("Escalate"),
        options: card.escalation_reasons.map(reason => ({
          text: { type: "plain_text", text: cut(literal(reason.label), 75) },
          value: optionValue(reason.id),
        })),
      }] },
    ],
    fallbackText: "Pick a reason to escalate.",
  };
}

/** "Why it matters", shown only to the person who asked. */
export function drawWhy(card: Pick<DeskCard, "why">): Drawn {
  const why = card.why.trim() ? card.why : "The desk gave no reason.";
  return {
    blocks: [richText({ type: "rich_text_section", elements: [
      textRun("Why it matters\n", { bold: true }), textRun(why),
    ] })],
    fallbackText: escapeSlack(why),
  };
}

export function drawReceipt(receipt: Receipt): Drawn {
  const summary = escapeSlack(receipt.summary);
  const who = nextNames(receipt);
  const next = who ? `Now with ${escapeSlack(who)}.` : undefined;
  const lines = next ? [summary, next] : [summary];
  const fallbackText = lines.join("\n");
  return {
    blocks: lines.map(section),
    fallbackText: fallbackText.trim() ? fallbackText : "Decision recorded.",
  };
}

export function drawRefusal(message: string): Drawn {
  const text = escapeSlack(message);
  return {
    blocks: [section(text)],
    fallbackText: text.trim() ? text : "Request refused.",
  };
}
