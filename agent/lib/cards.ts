/**
 * How Steve draws things in Slack. Package P03 implements this file.
 * Everything here is a pure function from desk data to a Slack card, so it is
 * tested without Slack.
 */
import type { Card, CardSummary, Digest, Receipt } from "./desk-types.ts";

/** A message Steve can post: a card with the plain text Slack shows in notifications. */
export interface Drawn {
  card: unknown;
  fallbackText: string;
}

/** Beat 1. One message: how many cards wait, how long the oldest has left, and a button per card. */
export function drawDigest(_digest: Digest, _cards: CardSummary[], _now: Date): Drawn {
  throw new Error("Not built yet: drawDigest");
}

/** Beats 2 and 4. The item, why it matters, the drafted choices, and only the allowed buttons. */
export function drawCard(_card: Card, _now: Date): Drawn {
  throw new Error("Not built yet: drawCard");
}

/** Beat 6. One line: who, what, when. Shows `receipt.summary` as the desk wrote it. */
export function drawReceipt(_receipt: Receipt): Drawn {
  throw new Error("Not built yet: drawReceipt");
}

/** Beat 5. A refusal in plain words, as the desk wrote it. */
export function drawRefusal(_message: string): Drawn {
  throw new Error("Not built yet: drawRefusal");
}
