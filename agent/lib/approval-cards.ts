/**
 * Decision 98: the approval Steve asks for before he files a drafted reply or a
 * suggested wording shows what will be filed, in words, not the request body.
 * Seen live: "body {"text": …, "conversation": [{"author": "U…"}]}". The
 * approval itself is unchanged: eve still asks, and owns the buttons.
 */
import { defineSlackRenderer, type SlackInteractionCard } from "eve/channels/slack";

type Input = Record<string, unknown> | undefined;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** What a person needs to approve, by tool. `undefined` keeps eve's own card. */
export function readableApproval(name: string | undefined, input: Input): Record<string, string> | undefined {
  const body = (input?.body ?? {}) as Record<string, unknown>;
  if (name === "desk__proposeDraft") {
    const place = (body.reply_to ?? {}) as Record<string, unknown>;
    const channel = text(place.channel);
    const read = Array.isArray(body.conversation) ? body.conversation.length : 0;
    return {
      "Reply to file": text(body.text),
      "Where it goes": /^[CG][A-Z0-9]+$/.test(channel) ? `A thread in <#${channel}>, once the desk's approver says yes` : "A chat thread, once the desk's approver says yes",
      "Read for context": `${read} message${read === 1 ? "" : "s"} from the thread`,
    };
  }
  if (name === "desk__suggestEdit") {
    return { "Card": text(input?.cardId) || "This card", "Suggested wording": text(body.text) };
  }
  return undefined;
}

export const approvalRenderer = defineSlackRenderer({
  interactionCard(card: SlackInteractionCard, next) {
    const call = card.interaction.call;
    const readable = readableApproval(call?.name, call?.input as Input);
    if (!call || !readable) return next(card);
    return next({ ...card, interaction: { ...card.interaction, call: { ...call, input: readable } } } as SlackInteractionCard);
  },
});
