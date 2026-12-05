import type { SlackInteractionAction, SlackInteractionContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import type { CardRef } from "./card-actions.ts";
import { refreshCard } from "./card-actions.ts";
import { desk } from "./desk-client.ts";
import { openEditForm } from "./edit-form.ts";

/**
 * A click on Edit. In a DM, Steve opens his own form (map P14, decision 77);
 * where the form can't open, the conversation lane takes it.
 */
export async function startEdit(ctx: SlackInteractionContext, ref: CardRef, action: SlackInteractionAction) {
  const { cardId, version } = ref;
  if (action.triggerId) {
    const actor = actorFromSlack(ctx.slack.teamId, action.user.id);
    let card = await desk.getCard(actor, cardId);
    if (card.version !== version || !card.allowed.includes("edit")) return "not_editable";
    // Decision 75: opening the form claims the card, so nobody else works on it meanwhile.
    // The claim changes the version; the form carries the new one. A desk without claims skips this.
    let claimed = false;
    if (card.allowed.includes("claim") || card.allowed.includes("release")) {
      try {
        card = await desk.claimCard(actor, cardId, { version, idempotencyKey: `edit:${cardId}:${version}:${action.user.id}` });
        claimed = true;
      } catch {
        // The form still opens; the desk checks the version when the wording is filed.
      }
    }
    if (await openEditForm(ctx.slack, action, card, { ...ref, version: card.version })) {
      if (claimed && action.messageTs) await refreshCard(ctx.slack, action.messageTs, actor, cardId, ref.digestTs);
      return "form_opened";
    }
    if (claimed) await desk.releaseCard(actor, cardId).catch(() => undefined);
  }
  // The interaction binds the thread root and the signed clicking person's auth.
  await ctx.send(`I clicked Edit and want to change the wording for this card: ${JSON.stringify({ cardId, version })}`);
  return "edit_started";
}
