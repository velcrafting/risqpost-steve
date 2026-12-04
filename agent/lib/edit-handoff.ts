import type { SlackInteractionAction, SlackInteractionContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import type { CardRef } from "./card-actions.ts";
import { desk } from "./desk-client.ts";
import { editFormEnabled, openEditForm } from "./edit-form.ts";

/**
 * A click on Edit. With the form route on (map P14), Steve opens his own form
 * in a DM; otherwise, or where the form can't open, the conversation lane takes it.
 */
export async function startEdit(ctx: SlackInteractionContext, ref: CardRef, action: SlackInteractionAction) {
  const { cardId, version } = ref;
  if (editFormEnabled() && action.triggerId) {
    const card = await desk.getCard(actorFromSlack(ctx.slack.teamId, action.user.id), cardId);
    if (card.version !== version || !card.allowed.includes("edit")) return "not_editable";
    if (await openEditForm(ctx.slack, action, card, ref)) return "form_opened";
  }
  // The interaction binds the thread root and the signed clicking person's auth.
  await ctx.send(`I clicked Edit and want to change the wording for this card: ${JSON.stringify({ cardId, version })}`);
  return "edit_started";
}
