/**
 * The button lane. A click on one of Steve's own buttons goes straight to the
 * desk: no model runs between a person's click and the record.
 *
 * Package P04 implements this file. The contract with the rest of the agent:
 * - every button Steve posts has an `actionId` from `CARD_ACTIONS` and a
 *   `value` built by `encodeCardRef`;
 * - `handleCardAction` returns `false` for a click it does not own.
 */
import type { SlackInteractionAction, SlackInteractionContext } from "eve/channels/slack";

export const CARD_ACTIONS = {
  /** Open one card from the digest. */
  open: "steve.card.open",
  /** Decide with a drafted choice. */
  decide: "steve.card.decide",
  /** Start an edit. Hands over to the conversation lane. */
  edit: "steve.card.edit",
  hold: "steve.card.hold",
  skip: "steve.card.skip",
  /** A select: the chosen option is the escalation reason. */
  escalate: "steve.card.escalate",
} as const;

export interface CardRef {
  cardId: string;
  /** The card version the button was drawn from. The desk refuses a stale one. */
  version: string;
  /** For `decide`: the drafted choice. */
  choiceId?: string;
}

export function encodeCardRef(ref: CardRef): string {
  return JSON.stringify(ref);
}

export function decodeCardRef(value: string | undefined): CardRef | null {
  if (!value) return null;
  try {
    const ref = JSON.parse(value) as Partial<CardRef>;
    return typeof ref.cardId === "string" && typeof ref.version === "string" ? (ref as CardRef) : null;
  } catch {
    return null;
  }
}

/** Returns `true` when the click was one of Steve's card buttons. */
export async function handleCardAction(
  action: SlackInteractionAction,
  _ctx: SlackInteractionContext,
): Promise<boolean> {
  const owned = (Object.values(CARD_ACTIONS) as string[]).includes(action.actionId);
  if (!owned) return false;
  // P04: build the actor with `actorFromSlack`, call the desk through
  // `agent/lib/desk-client.ts`, redraw the card and post the receipt.
  throw new Error(`Not built yet: ${action.actionId}`);
}
