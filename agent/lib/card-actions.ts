/**
 * The button lane. A click on one of Steve's own buttons goes straight to the
 * desk: no model runs between a person's click and the record.
 */
import type { SlackHandle, SlackInteractionAction, SlackInteractionContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import {
  drawActivity, drawCard, drawEscalationPicker, drawMoreMenu, drawReceipt, drawRefusal, drawSettled, drawWhy, settledLine,
} from "./cards.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Receipt } from "./desk-types.ts";
import { addPlace, caughtUp, follow, removePlace, watchResults } from "./card-trail.ts";
import { openReasonForm } from "./reason-form.ts";
import { isDirectMessage, showCard, sendPrivately, sendInThread, sendToDm, updateMessage } from "./slack-post.ts";
import { withLinkStep } from "./link-step.ts";
import { redrawRoomsAfter } from "./rooms.ts";

export const CARD_ACTIONS = {
  /** Open one card from the digest. */
  open: "steve.card.open",
  /** Decide with a drafted choice. */
  decide: "steve.card.decide",
  /** Start an edit: Steve's own form (map P14), or the conversation lane. */
  edit: "steve.card.edit",
  hold: "steve.card.hold",
  skip: "steve.card.skip",
  /** A select: the chosen option is the escalation reason. */
  escalate: "steve.card.escalate",
  /** The ⋯ menu: why it matters, view original, hold, skip, escalate. */
  more: "steve.card.more",
  /** On a native card: open the private menu of the actions it has no room for. */
  menu: "steve.card.menu",
  /** On a settled card: show the card's record privately. */
  receipt: "steve.card.receipt",
  /** Decision 75: the second approver sends the decision back. */
  decline: "steve.card.decline",
  /** Decision 75: on a settled card, undo the person's own last action. */
  undo: "steve.card.undo",
} as const;

/** Buttons on the digest itself, apart from Open. */
export const DIGEST_ACTIONS = {
  /** Map P11: pin the digest in the DM, so the person can keep it. */
  pin: "steve.digest.pin",
} as const;

/**
 * Pin the digest the button sits on. Slack shows the pin itself, so only a
 * failure gets a private line. Returns `true` when the click was a digest button.
 */
export async function handleDigestAction(action: SlackInteractionAction, { slack }: SlackInteractionContext): Promise<boolean> {
  if (action.actionId !== DIGEST_ACTIONS.pin) return false;
  const tell = (message: string) => sendPrivately(slack, action.user.id, drawRefusal(message));
  if (!action.messageTs || !isDirectMessage(slack.channelId)) {
    await tell("Steve can pin a digest only in your DM with him.");
    return true;
  }
  let error: string | undefined;
  try {
    const pinned = await slack.request("pins.add", { channel: slack.channelId, timestamp: action.messageTs });
    error = pinned.ok ? undefined : typeof pinned.error === "string" ? pinned.error : "failed";
  } catch {
    error = "failed";
  }
  console.info("Digest", { outcome: error ? `pin_${error === "already_pinned" ? "repeat" : "failed"}` : "pinned" });
  if (error === "already_pinned") await tell("This digest is already pinned.");
  else if (error) await tell("Steve could not pin this digest.");
  return true;
}

/** What an option in the ⋯ menu does. */
export type MoreAction = "why" | "original" | "hold" | "skip" | "escalate" | "claim" | "release" | "watch";
const MORE_ACTIONS: readonly MoreAction[] = ["why", "original", "hold", "skip", "escalate", "claim", "release", "watch"];

export interface CardRef {
  cardId: string;
  /** The card version the button was drawn from. The desk refuses a stale one. */
  version: string;
  /** For `decide`: the drafted choice. */
  choiceId?: string;
  /** For `escalate`: the selected reason. */
  reasonId?: string;
  /** For `escalate` from the private reason picker: the card message to redraw. */
  cardTs?: string;
  /** The digest message the card was opened from, in the same DM: ticked ✅ once nothing waits. */
  digestTs?: string;
  /** For `undo`: the receipt to undo. */
  receiptId?: string;
}

export interface MoreRef {
  cardId: string;
  version: string;
  action: MoreAction;
  /** From the private More menu: the card message to redraw. */
  cardTs?: string;
  /** The digest message the card was opened from. */
  digestTs?: string;
}

export function encodeCardRef(ref: CardRef): string {
  return JSON.stringify(ref);
}

export function decodeCardRef(value: string | undefined): CardRef | null {
  if (!value) return null;
  try {
    const ref = JSON.parse(value) as Partial<CardRef> | null;
    if (typeof ref?.cardId !== "string" || !ref.cardId || typeof ref.version !== "string") return null;
    if (ref.choiceId !== undefined && typeof ref.choiceId !== "string") return null;
    if (ref.reasonId !== undefined && typeof ref.reasonId !== "string") return null;
    if (ref.receiptId !== undefined && typeof ref.receiptId !== "string") return null;
    if (ref.cardTs !== undefined && (typeof ref.cardTs !== "string" || !SLACK_TS.test(ref.cardTs))) return null;
    if (ref.digestTs !== undefined && (typeof ref.digestTs !== "string" || !SLACK_TS.test(ref.digestTs))) return null;
    return ref as CardRef;
  } catch {
    return null;
  }
}

/** A ⋯ menu option value. Short keys: Slack allows 150 characters. */
export function encodeMoreRef({ cardId, version, action, cardTs, digestTs }: MoreRef): string {
  return JSON.stringify({ c: cardId, v: version, a: action, ...(cardTs && { t: cardTs }), ...(digestTs && { d: digestTs }) });
}

/** A Slack message timestamp, such as "1796220120.000002". */
const SLACK_TS = /^\d+\.\d+$/;

export function decodeMoreRef(value: string | undefined): MoreRef | null {
  if (!value) return null;
  try {
    const ref = JSON.parse(value) as { c?: unknown; v?: unknown; a?: unknown; t?: unknown; d?: unknown } | null;
    if (typeof ref?.c !== "string" || !ref.c || typeof ref.v !== "string") return null;
    if (!MORE_ACTIONS.includes(ref.a as MoreAction)) return null;
    if (ref.t !== undefined && (typeof ref.t !== "string" || !SLACK_TS.test(ref.t))) return null;
    if (ref.d !== undefined && (typeof ref.d !== "string" || !SLACK_TS.test(ref.d))) return null;
    return {
      cardId: ref.c, version: ref.v, action: ref.a as MoreAction,
      ...(ref.t ? { cardTs: ref.t as string } : {}), ...(ref.d ? { digestTs: ref.d as string } : {}),
    };
  } catch {
    return null;
  }
}

/** Remove a private message after its control was used. Only `response_url` can. */
async function deleteEphemeral(responseUrl: string | undefined) {
  if (!responseUrl || !/^https:\/\/hooks\.slack\.com\//.test(responseUrl)) return;
  try {
    await fetch(responseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ delete_original: true }),
    });
  } catch {
    // The picker stays; a second pick is refused as stale.
  }
}

const unavailable = "This card is no longer available to you.";
const cannotReach = "Steve could not reach the desk.";

export async function refreshCard(slack: SlackHandle, messageTs: string, actor: string, cardId: string, digestTs?: string) {
  try {
    const card = await desk.getCard(actor, cardId);
    return await updateMessage(slack, messageTs, drawCard(card, new Date(), { digestTs })) ? "updated" : "failed";
  } catch (error) {
    if (error instanceof DeskProblem && error.problem.code === "not_found") {
      await updateMessage(slack, messageTs, drawRefusal(unavailable));
      return "not_found";
    }
    return "failed";
  }
}

/** Returns `true` when the click was one of Steve's card buttons. */
export async function handleCardAction(
  action: SlackInteractionAction,
  ctx: SlackInteractionContext,
  startEdit?: (ctx: SlackInteractionContext, ref: CardRef, action: SlackInteractionAction) => Promise<unknown>,
): Promise<boolean> {
  const { slack } = ctx;
  const kinds = Object.keys(CARD_ACTIONS) as (keyof typeof CARD_ACTIONS)[];
  // Open buttons under the digest table and More menu buttons carry a suffix: "steve.card.open.2".
  const clicked = kinds.find(key =>
    CARD_ACTIONS[key] === action.actionId || action.actionId.startsWith(`${CARD_ACTIONS[key]}.`));
  if (!clicked) return false;

  const { user: { id: userId } } = action;
  let kind: Exclude<keyof typeof CARD_ACTIONS, "more"> | "why" | "original" | "pick" | "claim" | "release" | "watch";
  let ref: CardRef | null;
  if (clicked === "more") {
    const more = decodeMoreRef(action.selectedOptionValue ?? action.value);
    ref = more && {
      cardId: more.cardId, version: more.version,
      ...(more.cardTs && { cardTs: more.cardTs }), ...(more.digestTs && { digestTs: more.digestTs }),
    };
    kind = more?.action === "escalate" ? "pick" : more?.action ?? "why";
  } else {
    kind = clicked;
    ref = decodeCardRef(clicked === "escalate" ? action.selectedOptionValue : action.value);
  }
  // A pick in the private reason picker redraws the card it came from.
  const messageTs = ref?.cardTs ?? action.messageTs;
  if (!ref || !messageTs || (kind === "decide" && ref.choiceId === undefined) ||
      (kind === "escalate" && ref.reasonId === undefined) || (kind === "undo" && ref.receiptId === undefined)) {
    console.warn("Ignored invalid card click");
    return true;
  }
  const { cardId, version, choiceId, reasonId, receiptId, digestTs } = ref;
  if (kind === "original") return true; // Slack opens the link; nothing to record.
  // A button in the private More menu or reason picker: that menu has done its job.
  if (ref.cardTs) await deleteEphemeral(action.responseUrl);
  const logOutcome = (outcome: string) => console.info("Card action", { action: kind, cardId, outcome });
  const tellClicker = (message: string) => sendPrivately(slack, userId, drawRefusal(message));

  let actor: string;
  try {
    actor = actorFromSlack(slack.teamId, userId);
  } catch {
    logOutcome("invalid_identity");
    await tellClicker("Steve could not verify your Slack identity. Nothing was recorded.");
    return true;
  }

  if (kind === "edit") {
    if (!startEdit) {
      logOutcome("unavailable");
      await tellClicker("Editing is not built yet.");
      return true;
    }
    try {
      const started = await startEdit(ctx, ref, action);
      if (started === "not_editable") {
        logOutcome("not_editable");
        await tellClicker("This card changed or no longer waits on you. Open it again.");
      } else {
        logOutcome(started === "form_opened" ? "form_opened" : "edit_started");
      }
    } catch {
      logOutcome("delivery_failed");
      await tellClicker("Steve could not start the edit. Try again.");
    }
    return true;
  }

  if (kind === "receipt") {
    try {
      const { receipts } = await desk.listActivity(actor, cardId);
      await sendPrivately(slack, userId, drawActivity(receipts));
      logOutcome("receipt_shown");
    } catch (error) {
      const notFound = error instanceof DeskProblem && error.problem.code === "not_found";
      logOutcome(error instanceof DeskProblem ? error.problem.code : "desk_unavailable");
      await tellClicker(notFound ? unavailable : cannotReach);
    }
    return true;
  }

  if (kind === "watch") {
    // Decision 79: tell this person in the card's thread when it moves.
    const followed = await follow(cardId, {
      actor, userId, channel: slack.channelId, threadTs: messageTs, since: new Date().toISOString(),
    });
    logOutcome(followed ? "watching" : "watch_failed");
    if (followed) await sendInThread(slack, messageTs, drawRefusal("🔔 Watching. I'll tell you here when this card moves."));
    else await tellClicker("Steve could not start watching this card. Try again.");
    return true;
  }

  if (kind === "claim" || kind === "release") {
    // Decision 75: start or stop working on the card. The card redraws with its new version.
    try {
      // Decision 83: the version on the button and a key from the click, so a retried click changes nothing.
      const request = { version, idempotencyKey: `${action.actionId}:${cardId}:${version}:${userId}` };
      const card = kind === "claim" ? await desk.claimCard(actor, cardId, request) : await desk.releaseCard(actor, cardId, request);
      await updateMessage(slack, messageTs, drawCard(card, new Date(), { digestTs }));
      logOutcome(kind === "claim" ? "claimed" : "released");
    } catch (error) {
      const problem = error instanceof DeskProblem ? error.problem : undefined;
      if (problem?.code === "not_found") await updateMessage(slack, messageTs, drawRefusal(unavailable));
      else await refreshCard(slack, messageTs, actor, cardId, digestTs);
      logOutcome(problem?.code ?? "desk_unavailable");
      await tellClicker(problem?.code === "refused" || problem?.code === "not_found" ? (problem.code === "refused" ? problem.message : unavailable)
        : `${cannotReach} Nothing was recorded.`);
    }
    return true;
  }

  if (kind === "why" || kind === "pick" || kind === "menu") {
    try {
      const card = await desk.getCard(actor, cardId);
      if (kind === "why") {
        await sendPrivately(slack, userId, drawWhy(card));
      } else if (kind === "menu") {
        await sendPrivately(slack, userId, drawMoreMenu(card, messageTs));
      } else if (card.version !== version || !card.allowed.includes("escalate") || !card.escalation_reasons.length) {
        await refreshCard(slack, messageTs, actor, cardId, digestTs);
        await tellClicker("This card changed. Open it again and retry.");
      } else {
        await sendPrivately(slack, userId, drawEscalationPicker(card, messageTs, digestTs));
      }
      logOutcome(kind === "why" ? "why_shown" : kind === "menu" ? "menu_shown" : "picker_shown");
    } catch (error) {
      const notFound = error instanceof DeskProblem && error.problem.code === "not_found";
      // In a shared conversation (a room, decision 80) the card is not this person's to redraw.
      if (notFound && isDirectMessage(slack.channelId)) await updateMessage(slack, messageTs, drawRefusal(unavailable));
      logOutcome(error instanceof DeskProblem ? error.problem.code : "desk_unavailable");
      await tellClicker(notFound ? unavailable : `${cannotReach} Nothing was recorded.`);
    }
    return true;
  }

  if (kind === "hold" || kind === "skip" || kind === "decline") {
    // Decision 83: ask the person why first. The form files the action on submit.
    try {
      const card = await desk.getCard(actor, cardId);
      if (card.version !== version || !card.allowed.includes(kind)) {
        await refreshCard(slack, messageTs, actor, cardId, digestTs);
        logOutcome("stale");
        await tellClicker("This card changed. Open it again and retry.");
        return true;
      }
      const opened = await openReasonForm(slack, action, card, { action: kind, cardId, version, messageTs, ...(digestTs && { digestTs }) });
      logOutcome(opened ? "form_opened" : "form_failed");
      if (!opened) await tellClicker(`Open this card in your DM with Steve to ${kind} it.`);
    } catch (error) {
      const notFound = error instanceof DeskProblem && error.problem.code === "not_found";
      if (notFound && isDirectMessage(slack.channelId)) await updateMessage(slack, messageTs, drawRefusal(unavailable));
      logOutcome(error instanceof DeskProblem ? error.problem.code : "desk_unavailable");
      await tellClicker(notFound ? unavailable : `${cannotReach} Nothing was recorded.`);
    }
    return true;
  }

  let receipt: Receipt;
  let removedPlace = false;
  try {
    if (kind === "open") {
      const card = await desk.getCard(actor, cardId);
      if (!isDirectMessage(slack.channelId)) {
        // Cards go to the person's DM, never to a shared conversation.
        const sent = await sendToDm(slack, userId, drawCard(card, new Date()));
        if (sent?.ts) await addPlace(cardId, { channel: sent.channel, ts: sent.ts, actor });
        logOutcome(sent ? "opened_in_dm" : "delivery_failed");
        await tellClicker(sent ? "Sent to your DM." : "Steve could not show the card. Try again.");
        return true;
      }
      // In a DM the click came from a digest (or a nudge) in the same conversation: the card
      // carries that message, so Steve can tick it once nothing waits.
      // An Open on a link preview sits on the sharer's own message: nothing to tick there.
      const fromLink = action.actionId === `${CARD_ACTIONS.open}.link`;
      const openedFrom = fromLink ? undefined : action.messageTs;
      const sent = await showCard(slack, drawCard(card, new Date(), openedFrom ? { digestTs: openedFrom } : {}));
      if (sent) await addPlace(cardId, { channel: slack.channelId, ts: sent, actor, ...(openedFrom && { digestTs: openedFrom }) });
      logOutcome(sent !== null ? "opened" : "delivery_failed");
      if (sent === null) await tellClicker("Steve could not show the card. Try again.");
      return true;
    }
    const key = `${action.actionId}:${cardId}:${version}:${userId}`;
    if (kind === "undo") {
      // The settled line carries the card's version from just after the action, so a
      // repeated click repeats the same request and the desk records it once.
      receipt = await desk.actOnCard(actor, cardId, { version, action: "undo", receipt_id: receiptId }, `${key}:${receiptId}`);
      logOutcome(receipt.outcome);
      await refreshCard(slack, messageTs, actor, cardId, digestTs);
      await sendInThread(slack, ref.cardTs ?? (slack.threadTs || messageTs), drawReceipt({ ...receipt, next: null }));
      // Decision 98: the rooms show the undo too, even from a desk that sends no change events.
      await redrawRoomsAfter(slack.request, cardId);
      return true;
    }
    // Decision 79: this message is about to settle, so a change event must not redraw it.
    await removePlace(cardId, { channel: slack.channelId, ts: messageTs });
    removedPlace = true;
    receipt = kind === "decide"
      ? await desk.decideCard(actor, cardId, { version, choice_id: choiceId! }, key)
      : await desk.actOnCard(actor, cardId, {
        version, action: kind, ...(kind === "escalate" && { reason_id: reasonId }),
      }, key);
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    let message: string;
    switch (problem?.code) {
      case "refused":
      case "unknown_actor":
        message = problem.message;
        break;
      case "invalid_request":
        // An undo after its deadline: the desk says so in its own words.
        message = kind === "undo" ? problem.message : `${cannotReach} Nothing was recorded.`;
        // The settled line redraws without its Undo button.
        if (kind === "undo") await refreshCard(slack, messageTs, actor, cardId, digestTs);
        break;
      case "not_found":
        message = unavailable;
        if (isDirectMessage(slack.channelId)) await updateMessage(slack, messageTs, drawRefusal(message));
        break;
      case "stale":
        message = await refreshCard(slack, messageTs, actor, cardId, digestTs) === "not_found"
          ? unavailable : problem.message;
        break;
      default: {
        const connectionRefused = (error as { cause?: { code?: string } })?.cause?.code === "ECONNREFUSED";
        const rejected = error instanceof DeskProblem && error.status < 500;
        message = kind === "open" || connectionRefused || rejected
          ? `${cannotReach} Nothing was recorded.`
          : "Steve could not reach the desk to confirm your action. Try again.";
      }
    }
    logOutcome(problem?.code ?? "desk_unavailable");
    // Nothing settled: the card is still shown here, so it keeps its live redraws.
    if (removedPlace && problem?.code !== "not_found") await addPlace(cardId, { channel: slack.channelId, ts: messageTs, actor, ...(digestTs && { digestTs }) });
    // Decision 84: a person the desk doesn't know yet gets a button to link themselves.
    await sendPrivately(slack, userId, withLinkStep(drawRefusal(message), problem));
    return true;
  }

  logOutcome(receipt.outcome);
  const choiceNumber = Number(/^Approve (\d+)$/.exec(action.label ?? "")?.[1]) || undefined;
  await finishSettle(slack, {
    actor, userId, cardId, version, messageTs, receipt,
    line: settledLine(receipt, kind === "decide" ? choiceNumber : undefined),
    threadTs: ref.cardTs ?? (slack.threadTs || messageTs), digestTs,
  });
  return true;
}

/**
 * After the desk records an action: the card shrinks to one line, the receipt
 * goes in its thread, and a cleared digest gets its tick. The Edit form uses it too.
 */
export async function finishSettle(slack: SlackHandle, { actor, userId, cardId, version, messageTs, receipt, line, threadTs, digestTs }: {
  actor: string; userId: string; cardId: string; version: string; messageTs: string;
  receipt: Receipt; line: string; threadTs: string; digestTs?: string;
}) {
  // The card leaves this person's hands: it shrinks to one line.
  let title = "";
  let latest = version;
  try {
    ({ title, version: latest } = await desk.getCard(actor, cardId));
  } catch {
    // The card may be out of this person's sight now; the line still records the action.
  }
  // Decision 79: when the card moves on to someone else, Steve follows it for this person.
  const passedOn = receipt.outcome === "awaiting_approval" || receipt.outcome === "escalated";
  const following = passedOn
    ? Boolean(await follow(cardId, {
      actor, userId, channel: slack.channelId, threadTs: messageTs, since: receipt.at, seen: [receipt.id], personId: receipt.actor.id,
    }))
    : (await caughtUp(cardId, actor, receipt.at, { personId: receipt.actor.id, seen: [receipt.id] }), false);
  // Decision 91: a finished decision comes back with how it landed, in this thread.
  if (receipt.action === "decide" && receipt.outcome === "done") {
    await watchResults(cardId, { actor, userId, channel: slack.channelId, threadTs });
  }
  const settled = drawSettled({ id: cardId, version: latest, title, state: "done" }, line, { undo: receipt, following });
  const refresh = await updateMessage(slack, messageTs, settled) ? "updated" : "failed";
  // shortcut: a replay can repeat the thread line, deduplicate when delivery gains an idempotency key.
  const sent = await sendInThread(slack, threadTs, drawReceipt({ ...receipt, next: null }));
  if (refresh === "failed" || !sent) {
    await sendPrivately(slack, userId, drawRefusal("The desk recorded your action. Steve could not finish updating Slack."));
  }
  await sendApprovedReply(slack, userId, receipt);
  await tickClearedDigest(slack, actor, digestTs);
  // Decision 98: the rooms' command centers and topics follow Steve's own writes within seconds,
  // even from a desk that sends no change events. A change event for the same card joins this redraw.
  await redrawRoomsAfter(slack.request, cardId);
}

/**
 * Decision 82: a decision that finishes a card answering a chat thread carries
 * `receipt.reply`. Steve sends that wording in the thread, naming who approved it.
 * Only the desk's receipt says what goes out; Steve never sends a draft by itself.
 */
export async function sendApprovedReply(slack: SlackHandle, userId: string, receipt: Receipt) {
  const reply = receipt.reply;
  if (!reply || !/^[CG][A-Z0-9]+$/.test(reply.channel) || !/^\d+\.\d+$/.test(reply.thread_ts) || !reply.text) return false;
  try {
    // shortcut: a replay can repeat the reply, deduplicate when delivery gains an idempotency key.
    const sent = await slack.request("chat.postMessage", {
      channel: reply.channel, thread_ts: reply.thread_ts, text: reply.text, unfurl_links: false,
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: reply.text } },
        { type: "context", elements: [{ type: "mrkdwn", text: `Approved by <@${userId}> on the desk` }] },
      ],
    });
    if (sent.ok) {
      console.info("Approved reply", { outcome: "sent" });
      return true;
    }
  } catch {
    // Log only the outcome.
  }
  console.warn("Approved reply", { outcome: "failed" });
  await slack.request("chat.postEphemeral", {
    channel: slack.channelId, user: userId,
    text: `The desk approved the reply. Steve couldn't send it in <#${reply.channel}>; invite Steve there and send it yourself.`,
  }).catch(() => undefined);
  return false;
}

/**
 * Map P11: once nothing waits for this person, tick the digest the card came
 * from with ✅. Steve keeps no record of the digest; the card's buttons carry it.
 * Only in a DM, so the tick never lands in a shared conversation.
 */
export async function tickClearedDigest(slack: SlackHandle, actor: string, digestTs: string | undefined) {
  if (!digestTs || !isDirectMessage(slack.channelId)) return;
  try {
    const { cards } = await desk.listWaiting(actor);
    if (cards.length) return;
    const ticked = await slack.request("reactions.add", { channel: slack.channelId, timestamp: digestTs, name: "white_check_mark" });
    // A second tick is not an error to the person.
    const outcome = ticked.ok || ticked.error === "already_reacted" ? "ticked" : "tick_failed";
    console.info("Digest", { outcome });
  } catch {
    console.warn("Digest", { outcome: "tick_failed" });
  }
}
