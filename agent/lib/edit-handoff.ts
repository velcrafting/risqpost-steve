import type { SlackInteractionContext } from "eve/channels/slack";

export function startEdit(ctx: SlackInteractionContext, cardId: string, version: string) {
  // The interaction binds the thread root and the signed clicking person's auth.
  return ctx.send(`I clicked Edit and want to change the wording for this card: ${JSON.stringify({ cardId, version })}`);
}
