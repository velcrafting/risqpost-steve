/**
 * Decision 76: the desk tells Steve when a card changes. It sends a signed
 * `card.changed` event that names the card and its new version and carries
 * nothing from the card. Steve reads the card again as each subscriber, so the
 * desk still decides what each person may see.
 *
 * The signature is HMAC-SHA256 over `<timestamp>.<raw body>` with a secret the
 * desk and Steve share (`DESK_EVENTS_SECRET`), sent as `X-Desk-Signature: v1=<hex>`
 * with `X-Desk-Timestamp` in Unix seconds. Steve refuses one more than five
 * minutes old.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { CardChanged, CardResultsReady, ListeningSpike } from "./desk-types.ts";

/** Every event the desk may send (decisions 76, 91 and 92). */
export type DeskEvent = CardChanged | CardResultsReady | ListeningSpike;

export const SIGNATURE_HEADER = "X-Desk-Signature";
export const TIMESTAMP_HEADER = "X-Desk-Timestamp";
const MAX_SKEW_SECONDS = 300;

const sign = (secret: string, timestamp: string, body: string) =>
  "v1=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");

/** Headers and body for one event, as the desk sends it. */
export function signedEvent(event: DeskEvent, secret: string, now = Date.now()) {
  const body = JSON.stringify(event);
  const timestamp = String(Math.floor(now / 1000));
  return {
    body,
    headers: {
      "content-type": "application/json",
      [TIMESTAMP_HEADER]: timestamp,
      [SIGNATURE_HEADER]: sign(secret, timestamp, body),
    },
  };
}

/** The event, if the signature matches and is fresh; otherwise null. */
export function verifyEvent(headers: Headers, body: string, secret: string | undefined, now = Date.now()): DeskEvent | null {
  const timestamp = headers.get(TIMESTAMP_HEADER) ?? "";
  const signature = headers.get(SIGNATURE_HEADER) ?? "";
  if (!secret || !/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return null;
  const a = Buffer.from(signature);
  const b = Buffer.from(sign(secret, timestamp, body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const event = JSON.parse(body) as Partial<CardChanged> & Partial<Omit<CardResultsReady, "type">> & { warroom_id?: unknown } | null;
    if (typeof event?.id !== "string" || !event.id || typeof event.at !== "string") return null;
    // Decision 92: listening saw a spike. Only the war room's id.
    if ((event.type as string) === "listening.spike") {
      return typeof event.warroom_id === "string" && event.warroom_id
        ? { id: event.id, type: "listening.spike", warroom_id: event.warroom_id, at: event.at } : null;
    }
    if (typeof event.card_id !== "string" || !event.card_id) return null;
    // Decision 91: results are in for a card. Nothing from the card or its results.
    if ((event.type as string) === "card.results") return { id: event.id, type: "card.results", card_id: event.card_id, at: event.at };
    if (event.type !== "card.changed" || typeof event.version !== "string") return null;
    return { id: event.id, type: event.type, card_id: event.card_id, version: event.version, at: event.at };
  } catch {
    return null;
  }
}
