/**
 * Decision 79: when the desk says a card changed, Steve redraws every message
 * that shows it, as the person it was drawn for, and tells each follower what
 * happened, in the card's own thread, in the desk's own words. No model runs.
 */
import { callSlackApi, type SlackHandle } from "eve/channels/slack";
import { drawCard, drawRefusal, escapeSlack, toSlackMessage, type Drawn } from "./cards.ts";
import { caughtUp, readTrail, removePlace, unfollow, watchResults, type Follower, type Place } from "./card-trail.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Card, Receipt } from "./desk-types.ts";
import { isRoomPlace, redrawRoomPlace } from "./rooms.ts";

type Request = SlackHandle["request"];

/** Slack calls with Steve's own bot credential, for work that no Slack request started. */
export const botRequest: Request = (operation, body) => callSlackApi({ botToken: undefined, operation, body });

const unavailable = "This card is no longer available to you.";
// A hold can be undone, so only a finished card ends a follow or a redraw.
const settled = (card: Card) => card.state === "done";

async function cardAs(actor: string, cardId: string): Promise<Card | null> {
  try {
    return await desk.getCard(actor, cardId);
  } catch (error) {
    if (error instanceof DeskProblem && (error.problem.code === "not_found" || error.problem.code === "unknown_actor")) return null;
    throw error;
  }
}

async function update(request: Request, channel: string, ts: string, drawn: Drawn) {
  try {
    return (await request("chat.update", { channel, ts, ...toSlackMessage(drawn) })).ok === true;
  } catch {
    return false;
  }
}

async function redraw(cardId: string, place: Place, request: Request, now: Date) {
  if (isRoomPlace(place)) return redrawRoomPlace(request, cardId, place, now);
  const card = await cardAs(place.actor, cardId);
  const drawn = card ? drawCard(card, now, place.digestTs ? { digestTs: place.digestTs } : {}) : drawRefusal(unavailable);
  const updated = await update(request, place.channel, place.ts, drawn);
  // A card that left this person's sight, or is finished, has nothing more to redraw.
  if (!card || settled(card) || !updated) await removePlace(cardId, place);
  return updated ? (card ? "redrawn" : "gone") : "failed";
}

/** One line per thing that happened: "Mara approved it. Now with Dana." */
export function drawUpdate(card: Pick<Card, "title"> | null, receipts: Receipt[]): Drawn {
  const title = card?.title.trim() ? escapeSlack(card.title.trim()) : "This card";
  const lines = receipts.map(receipt =>
    escapeSlack(receipt.summary) + (receipt.next ? ` Now with ${escapeSlack(receipt.next.display_name)}.` : ""));
  const text = `🔔 *${title}*\n${lines.join("\n")}`;
  return { blocks: [{ type: "section", text: { type: "mrkdwn", text: text.slice(0, 3000) } }], fallbackText: `Update: ${title}` };
}

async function tell(cardId: string, follower: Follower, request: Request) {
  const card = await cardAs(follower.actor, cardId);
  let receipts: Receipt[] = [];
  if (card) {
    try {
      ({ receipts } = await desk.listActivity(follower.actor, cardId));
    } catch {
      return "failed";
    }
  }
  const news = receipts.filter(receipt => receipt.at >= follower.since && !follower.seen?.includes(receipt.id) &&
    receipt.actor.id !== follower.personId);
  if (!card) {
    // The card left their sight: say so once, and stop following.
    await request("chat.postMessage", { channel: follower.channel, thread_ts: follower.threadTs, ...toSlackMessage(drawRefusal(unavailable)) }).catch(() => undefined);
    await unfollow(cardId, follower.actor);
    return "gone";
  }
  if (news.length) {
    const sent = await request("chat.postMessage", {
      channel: follower.channel, thread_ts: follower.threadTs, ...toSlackMessage(drawUpdate(card, news)),
    }).then(response => response.ok === true, () => false);
    if (!sent) return "failed";
    const latest = news.map(receipt => receipt.at).sort().at(-1)!;
    await caughtUp(cardId, follower.actor, latest, { seen: news.filter(receipt => receipt.at === latest).map(receipt => receipt.id) });
  }
  if (settled(card)) {
    // Decision 91: a follower of a card that was decided hears how it landed, in the same thread.
    if (receipts.some(receipt => receipt.action === "decide" && receipt.outcome === "done")) {
      await watchResults(cardId, { actor: follower.actor, userId: follower.userId, channel: follower.channel, threadTs: follower.threadTs });
    }
    await unfollow(cardId, follower.actor);
  }
  return news.length ? "told" : "quiet";
}

/** Run after the desk's `card.changed`. Never throws. */
export async function followChange(cardId: string, request: Request = botRequest, now = new Date()) {
  const trail = await readTrail(cardId, now.getTime());
  const outcomes: string[] = [];
  for (const place of trail.places) outcomes.push(await redraw(cardId, place, request, now).catch(() => "failed"));
  for (const follower of trail.followers) outcomes.push(await tell(cardId, follower, request).catch(() => "failed"));
  if (outcomes.length) console.info("Card follow", { cardId, places: trail.places.length, followers: trail.followers.length, outcomes });
  return outcomes;
}
