/**
 * Drawing. Desk data becomes Slack Block Kit.
 *
 * Desk text never goes into Slack mrkdwn unescaped. It goes into `rich_text`
 * elements and `plain_text` objects, which Slack shows literally, or through
 * `escapeSlack` where mrkdwn is the only option (context lines).
 */
import { CARD_ACTIONS, encodeCardRef, encodeMoreRef, type MoreAction } from "./card-actions.ts";
import type { Card as DeskCard, CardSummary, Digest, Receipt } from "./desk-types.ts";

/** A Slack Block Kit block. */
export type SlackBlock = { type: string; [field: string]: unknown };

export interface Drawn {
  blocks: SlackBlock[];
  fallbackText: string;
}

export function escapeSlack(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/@(channel|here|everyone)\b/gi, "@​$1");
}

/** `rich_text` shows text literally; only break the broadcast words. */
function literal(text: string): string {
  return text.replace(/@(channel|here|everyone)\b/gi, "@​$1");
}

export function toSlackMessage({ blocks, fallbackText }: Drawn) {
  return { blocks, text: fallbackText, mrkdwn: false };
}

const plain = (text: string) => ({ type: "plain_text", text, emoji: true });
const section = (text: string): SlackBlock => ({ type: "section", text: { type: "plain_text", text } });
const context = (mrkdwn: string): SlackBlock => ({ type: "context", elements: [{ type: "mrkdwn", text: mrkdwn }] });
const richText = (...elements: unknown[]): SlackBlock => ({ type: "rich_text", elements });
const textRun = (text: string, style?: Record<string, boolean>) => ({ type: "text", text: literal(text), ...(style && { style }) });

/** Cut a string for a Slack field with a length limit. */
function cut(text: string, max: number) {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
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
 */
export function drawDigest(digest: Digest, cards: CardSummary[], now: Date): Drawn {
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
  blocks.push({ type: "divider" });
  for (const { id, version, title, group, priority, due_at } of ordered.slice(0, 10)) {
    blocks.push(
      {
        type: "section",
        text: { type: "plain_text", text: literal(title.trim() ? title : "Decision"), emoji: false },
        accessory: {
          type: "button", action_id: CARD_ACTIONS.open, text: plain("Open"),
          value: encodeCardRef({ cardId: id, version }),
        },
      },
      context([statusLine(priority, due_at, now), ...(group.trim() ? [escapeSlack(group)] : [])].join(" · ")),
    );
  }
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

/** How a settled card reads for the person who settled it. */
export function settledLine(receipt: Receipt, choiceNumber?: number): string {
  const next = receipt.next ? ` · now with ${receipt.next.display_name}` : "";
  const approved = `Approved${choiceNumber ? " " + choiceNumber : ""} by you`;
  switch (receipt.outcome) {
    case "done": return `✅ ${approved}`;
    case "awaiting_approval": return `📨 ${approved} · sent for a second approval${next}`;
    case "held": return "⏸️ Held by you";
    case "skipped": return "⏭️ Skipped by you";
    case "escalated": return `↗️ Escalated by you${next}`;
  }
}

/**
 * A settled card shrinks to one line and a View receipt button. With no
 * receipt (a card opened after it was settled) the line says the state.
 */
export function drawSettled(card: Pick<DeskCard, "id" | "version" | "title" | "state">, line?: string): Drawn {
  const title = card.title.trim() ? card.title : "Decision";
  const status = line ?? (card.state === "held" ? "⏸️ Held" : card.state === "done" ? "✅ Done" : "📨 With someone else");
  const text = `${status} · ${literal(title)}`;
  return {
    blocks: [{
      type: "section",
      text: { type: "plain_text", text: cut(text, 3000), emoji: true },
      accessory: {
        type: "button", action_id: CARD_ACTIONS.receipt, text: plain("View receipt"),
        value: encodeCardRef({ cardId: card.id, version: card.version }),
      },
    }],
    fallbackText: escapeSlack(text),
  };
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
};

/**
 * The calm card: a bold title, one status line, the item as a quote, the
 * numbered choices and one row of buttons. Everything else is in the ⋯ menu.
 */
export function drawCard(card: DeskCard, now: Date): Drawn {
  if (card.state === "done" || card.state === "held") return drawSettled(card);
  const blocks: SlackBlock[] = [];
  const title = card.title.trim() ? card.title : "Decision";
  blocks.push(richText({ type: "rich_text_section", elements: [textRun(title, { bold: true })] }));
  blocks.push(context(statusLine(card.priority, card.due_at, now)));
  if (card.history_note) blocks.push(context(escapeSlack(card.history_note)));

  const quote = [textRun(card.item.text)];
  if (card.item.author) quote.push(textRun(`\n— ${card.item.author}`, { italic: true }));
  blocks.push(richText({ type: "rich_text_quote", elements: quote }));

  if (card.choices.length) {
    blocks.push(richText({
      type: "rich_text_list", style: "ordered",
      elements: card.choices.map(choice => ({ type: "rich_text_section", elements: [textRun(choice.text)] })),
    }));
  }

  const allowed = card.allowed;
  const ref = { cardId: card.id, version: card.version };
  const row: unknown[] = [];
  if (allowed.includes("decide")) {
    for (const [index, choice] of card.choices.entries()) {
      const number = index + 1;
      row.push({
        type: "button",
        action_id: CARD_ACTIONS.decide,
        text: plain(`Approve ${number}`),
        value: encodeCardRef({ ...ref, choiceId: choice.id }),
        ...(index === 0 && { style: "primary" }),
        confirm: {
          title: plain(`Approve choice ${number}?`),
          text: plain(cut(`“${literal(choice.text)}”\n\nSteve files this as your decision.`, 300)),
          confirm: plain("Approve"),
          deny: plain("Not yet"),
        },
      });
    }
  }
  if (allowed.includes("edit")) {
    row.push({ type: "button", action_id: CARD_ACTIONS.edit, text: plain("Edit"), value: encodeCardRef(ref) });
  }

  {
    const more: MoreAction[] = ["why"];
    const link = card.item.link && /^https:\/\//.test(card.item.link) ? card.item.link : undefined;
    if (link) more.push("original");
    if (allowed.includes("hold")) more.push("hold");
    if (allowed.includes("skip")) more.push("skip");
    if (allowed.includes("escalate") && card.escalation_reasons.length) more.push("escalate");
    row.push({
      type: "overflow",
      action_id: CARD_ACTIONS.more,
      options: more.map(action => ({
        text: plain(moreLabels[action]),
        value: encodeMoreRef({ ...ref, action }),
        ...(action === "original" && { url: link }),
      })),
    });
  }
  if (row.length) blocks.push({ type: "actions", elements: row });
  if (!allowed.length) blocks.push(context("Waiting on someone else."));

  return {
    blocks,
    fallbackText: `${escapeSlack(title)}\n${statusFallback(card.priority, card.due_at, now)}`,
  };
}

/** The reason picker that "Escalate…" opens, privately, under the card. */
export function drawEscalationPicker(card: Pick<DeskCard, "id" | "version" | "escalation_reasons">, cardTs: string): Drawn {
  const ref = { cardId: card.id, version: card.version, cardTs };
  return {
    blocks: [
      section("Who should take this? Pick a reason."),
      { type: "actions", elements: [{
        type: "static_select",
        action_id: CARD_ACTIONS.escalate,
        placeholder: plain("Escalate"),
        options: card.escalation_reasons.map(reason => ({
          text: { type: "plain_text", text: cut(literal(reason.label), 75) },
          value: JSON.stringify({ ...ref, reasonId: reason.id }),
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
  const next = receipt.next ? `Now with ${escapeSlack(receipt.next.display_name)}.` : undefined;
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
