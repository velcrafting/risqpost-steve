import {
  Actions, Button, Card, CardText, Select, SelectOption, cardToBlocks,
  type ActionsElement, type CardChild, type CardElement,
} from "eve/channels/slack";
import { CARD_ACTIONS, encodeCardRef } from "./card-actions.ts";
import type { Card as DeskCard, CardSummary, Digest, Receipt } from "./desk-types.ts";

export interface Drawn {
  card: CardElement;
  fallbackText: string;
}

function escapeSlack(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replace(/@(channel|here|everyone)\b/gi, "@\u200b$1");
}

// eve renders even unstyled CardText as mrkdwn. Desk content needs literal text.
export function toSlackMessage({ card, fallbackText }: Drawn) {
  const blocks = cardToBlocks(card).map(block => {
    const { text } = block;
    if (block.type === "section" && text && typeof text === "object") {
      return { ...block, text: { ...text, type: "plain_text" } };
    }
    return block;
  });
  return { blocks, text: fallbackText, mrkdwn: false };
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

export function drawDigest(digest: Digest, cards: CardSummary[], now: Date): Drawn {
  const title = `${digest.waiting} waiting for you`;
  const summary: string[] = [];
  if (digest.urgent > 0) summary.push(`${digest.urgent} urgent`);

  let oldestDueAt: string | undefined;
  for (const { due_at } of cards) {
    if (due_at && (!oldestDueAt || Date.parse(due_at) < Date.parse(oldestDueAt))) {
      oldestDueAt = due_at;
    }
  }
  const dueAt = oldestDueAt ?? digest.oldest_due_at;
  if (dueAt) {
    const verb = Date.parse(dueAt) > now.getTime() ? "has" : "is";
    summary.push(`The oldest ${verb} ${deadline(dueAt, now)}`);
  }

  const children: CardChild[] = summary.map(line => CardText(line));
  for (const { id, version, title, group, due_at } of cards.slice(0, 10)) {
    children.push(
      CardText(`${escapeSlack(title)}\n${escapeSlack(group)} · ${due_at ? deadline(due_at, now) : "No deadline"}`),
      Actions([Button({ id: CARD_ACTIONS.open, label: "Open", value: encodeCardRef({ cardId: id, version }) })]),
    );
  }
  if (cards.length > 10) children.push(CardText(`${cards.length - 10} more`));
  return { card: Card({ title, children }), fallbackText: [title, ...summary].join("\n") };
}

export function drawCard(card: DeskCard, now: Date): Drawn {
  const heading = escapeSlack([card.title, card.group].filter(Boolean).join("\n"));
  const children: CardChild[] = [];
  if (card.history_note) children.push(CardText(escapeSlack(card.history_note)));
  children.push(
    CardText(heading),
    CardText(escapeSlack([card.item.text, card.item.author].filter(Boolean).join("\n"))),
    CardText(escapeSlack(card.why)),
    CardText(card.due_at ? deadline(card.due_at, now) : "No deadline"),
  );

  const settled = card.state === "done" || card.state === "held";
  const allowed = settled ? [] : card.allowed;
  const ref = { cardId: card.id, version: card.version };
  for (const [index, choice] of card.choices.entries()) {
    children.push(CardText(escapeSlack(choice.text)));
    if (allowed.includes("decide")) {
      children.push(Actions([Button({
        id: CARD_ACTIONS.decide,
        label: `Approve choice ${index + 1}`,
        value: encodeCardRef({ ...ref, choiceId: choice.id }),
      })]));
    }
  }

  const actions: ActionsElement["children"] = [];
  for (const [action, label] of [["edit", "Edit"], ["hold", "Hold"], ["skip", "Skip"]] as const) {
    if (allowed.includes(action)) {
      actions.push(Button({ id: CARD_ACTIONS[action], label, value: encodeCardRef(ref) }));
    }
  }
  if (allowed.includes("escalate") && card.escalation_reasons.length) {
    actions.push(Select({
      id: CARD_ACTIONS.escalate,
      label: "Escalate",
      placeholder: "Escalate",
      options: card.escalation_reasons.map(reason => SelectOption({
        label: escapeSlack(reason.label),
        value: JSON.stringify({ ...ref, reasonId: reason.id }),
      })),
    }));
  }
  if (actions.length) children.push(Actions(actions));
  if (!settled && !allowed.length) children.push(CardText("Waiting on someone else."));
  return { card: Card({ children }), fallbackText: heading.trim() ? heading : "Decision card." };
}

export function drawReceipt(receipt: Receipt): Drawn {
  const summary = escapeSlack(receipt.summary);
  const next = receipt.next ? `Now with ${escapeSlack(receipt.next.display_name)}.` : undefined;
  const lines = next ? [summary, next] : [summary];
  const fallbackText = lines.join("\n");
  return {
    card: Card({ children: lines.map(line => CardText(line)) }),
    fallbackText: fallbackText.trim() ? fallbackText : "Decision recorded.",
  };
}

export function drawRefusal(message: string): Drawn {
  const text = escapeSlack(message);
  return {
    card: Card({ children: [CardText(text)] }),
    fallbackText: text.trim() ? text : "Request refused.",
  };
}
