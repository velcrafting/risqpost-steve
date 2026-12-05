/**
 * Decision 83: the reason form. Hold, Skip and Decline ask the person why
 * before anything goes to the desk. Steve opens his own Slack modal: a reason
 * from the card's list when the desk gives one, and the person's own note,
 * which a desk may require for a hold. The person's submit is the approval.
 * Steve never picks a reason or writes a note for anyone. No model runs.
 */
import type {
  SlackHandle, SlackInteractionAction, SlackViewContext, SlackViewEvent, SlackViewResponse,
} from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { finishSettle } from "./card-actions.ts";
import { settledLine } from "./cards.ts";
import { addPlace, removePlace } from "./card-trail.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Card } from "./desk-types.ts";
import { isDirectMessage } from "./slack-post.ts";

export type ReasonAction = "hold" | "skip" | "decline";

export const REASON_FORM = {
  callbackId: "steve.reason",
  pickBlock: "steve.reason.pick",
  pickAction: "reason",
  noteBlock: "steve.reason.note",
  noteAction: "note",
} as const;

const NOTE_LIMIT = 1000;
const SLACK_TS = /^\d+\.\d+$/;
const ACTIONS: readonly ReasonAction[] = ["hold", "skip", "decline"];

export interface ReasonMeta {
  action: ReasonAction;
  cardId: string;
  version: string;
  channelId: string;
  messageTs: string;
  threadTs: string;
  digestTs?: string;
}

const plain = (text: string) => ({ type: "plain_text", text, emoji: true });
const clip = (text: string, limit: number) => text.length > limit ? text.slice(0, limit - 1) + "…" : text;

const WORDING: Record<ReasonAction, { title: string; submit: string; pick: string; note: string }> = {
  hold: { title: "Hold this card", submit: "Hold", pick: "Reason", note: "Why are you holding it?" },
  skip: { title: "Skip this card", submit: "Skip", pick: "Reason", note: "Anything to add?" },
  decline: { title: "Decline", submit: "Decline", pick: "Reason", note: "What should change?" },
};

/** The card's reasons for this action, as the desk lists them. */
export function reasonsFor(card: Pick<Card, "skip_reasons" | "decline_reasons">, action: ReasonAction) {
  if (action === "skip") return card.skip_reasons ?? [];
  if (action === "decline") return card.decline_reasons ?? [];
  return [];
}

/** A hold needs the person's note when the desk says so. A reason from a list is never optional. */
export function noteRequired(card: Pick<Card, "hold_note_required">, action: ReasonAction) {
  return action === "hold" && card.hold_note_required === true;
}

export function drawReasonForm(card: Pick<Card, "title" | "skip_reasons" | "decline_reasons" | "hold_note_required">, meta: ReasonMeta) {
  const wording = WORDING[meta.action];
  const reasons = reasonsFor(card, meta.action);
  const required = noteRequired(card, meta.action);
  return {
    type: "modal",
    callback_id: REASON_FORM.callbackId,
    private_metadata: JSON.stringify({
      a: meta.action, c: meta.cardId, v: meta.version, ch: meta.channelId, m: meta.messageTs, t: meta.threadTs,
      ...(meta.digestTs && { d: meta.digestTs }),
    }),
    title: plain(wording.title),
    submit: plain(wording.submit),
    close: plain("Cancel"),
    blocks: [
      { type: "section", text: plain(clip(card.title.trim() || "Decision", 3000)) },
      ...(reasons.length ? [{
        type: "input",
        block_id: REASON_FORM.pickBlock,
        label: plain(wording.pick),
        element: {
          type: "static_select",
          action_id: REASON_FORM.pickAction,
          placeholder: plain("Pick a reason"),
          options: reasons.slice(0, 100).map(reason => ({ text: plain(clip(reason.label, 75)), value: clip(reason.id, 150) })),
        },
      }] : []),
      {
        type: "input",
        block_id: REASON_FORM.noteBlock,
        optional: !required,
        label: plain(wording.note),
        element: { type: "plain_text_input", action_id: REASON_FORM.noteAction, multiline: true, max_length: NOTE_LIMIT },
        hint: plain(required ? "The desk needs your own words for a hold." : "Your words go to the desk with the card."),
      },
    ],
  };
}

export function decodeReasonMeta(value: unknown): ReasonMeta | null {
  if (typeof value !== "string") return null;
  try {
    const m = JSON.parse(value) as Record<string, unknown> | null;
    if (!ACTIONS.includes(m?.a as ReasonAction)) return null;
    if (typeof m?.c !== "string" || !m.c || typeof m.v !== "string") return null;
    if (typeof m.ch !== "string" || !isDirectMessage(m.ch)) return null;
    if (typeof m.m !== "string" || !SLACK_TS.test(m.m) || typeof m.t !== "string" || !SLACK_TS.test(m.t)) return null;
    if (m.d !== undefined && (typeof m.d !== "string" || !SLACK_TS.test(m.d))) return null;
    return {
      action: m.a as ReasonAction, cardId: m.c, version: m.v, channelId: m.ch, messageTs: m.m, threadTs: m.t,
      ...(typeof m.d === "string" && { digestTs: m.d }),
    };
  } catch {
    return null;
  }
}

/** Open the form for a Hold, Skip or Decline click. False when it can't open here. Only in a DM. */
export async function openReasonForm(
  slack: Pick<SlackHandle, "request" | "channelId" | "threadTs">,
  action: Pick<SlackInteractionAction, "triggerId">,
  card: Pick<Card, "title" | "skip_reasons" | "decline_reasons" | "hold_note_required">,
  meta: Omit<ReasonMeta, "channelId" | "threadTs">,
) {
  if (!action.triggerId || !isDirectMessage(slack.channelId)) return false;
  const view = drawReasonForm(card, { ...meta, channelId: slack.channelId, threadTs: slack.threadTs || meta.messageTs });
  try {
    const opened = await slack.request("views.open", { trigger_id: action.triggerId, view });
    return opened.ok === true;
  } catch {
    return false;
  }
}

export type ReasonResponse = { action: "clear" } | { action: "errors"; errors: Record<string, string> };

const errorAt = (block: string, message: string): ReasonResponse => ({ action: "errors", errors: { [block]: clip(message, 1000) } });

interface Submission {
  user?: { id?: unknown; team_id?: unknown };
  team?: { id?: unknown } | null;
  view?: {
    private_metadata?: unknown;
    state?: { values?: Record<string, Record<string, { value?: unknown; selected_option?: { value?: unknown } | null }>> };
  };
}

type FormOptions = { waitUntil: (task: Promise<unknown>) => void; request: SlackHandle["request"] };

/** eve's `onView` for the reason form. A cancel needs nothing: nothing was claimed. */
export async function handleReasonView(event: SlackViewEvent, ctx: SlackViewContext): Promise<SlackViewResponse | void> {
  if (event.callbackId !== REASON_FORM.callbackId || event.type === "close") return;
  return handleReasonSubmission(event.raw as Submission, { waitUntil: ctx.waitUntil, request: ctx.slack.request });
}

export async function handleReasonSubmission(payload: Submission, { waitUntil, request }: FormOptions): Promise<ReasonResponse> {
  const meta = decodeReasonMeta(payload.view?.private_metadata);
  const userId = typeof payload.user?.id === "string" ? payload.user.id : "";
  const teamId = typeof payload.user?.team_id === "string" ? payload.user.team_id
    : typeof payload.team?.id === "string" ? payload.team.id : undefined;
  const values = payload.view?.state?.values ?? {};
  const picked = values[REASON_FORM.pickBlock]?.[REASON_FORM.pickAction]?.selected_option?.value;
  const rawNote = values[REASON_FORM.noteBlock]?.[REASON_FORM.noteAction]?.value;
  const note = typeof rawNote === "string" ? rawNote.trim() : "";
  const log = (outcome: string) => console.info("Reason form", { action: meta?.action, cardId: meta?.cardId, outcome });
  if (note.length > NOTE_LIMIT) {
    log("note_too_long");
    // Steve never shortens a person's words; the person does.
    return errorAt(REASON_FORM.noteBlock, `Write a note of up to ${NOTE_LIMIT.toLocaleString("en")} characters.`);
  }
  if (!meta) {
    log("invalid_form");
    return errorAt(REASON_FORM.noteBlock, "Steve could not read this form. Close it and try again.");
  }

  let actor: string;
  try {
    actor = actorFromSlack(teamId, userId);
  } catch {
    log("invalid_identity");
    return errorAt(REASON_FORM.noteBlock, "Steve could not verify your Slack identity. Nothing was recorded.");
  }

  let placeRemoved = false;
  try {
    const key = `${REASON_FORM.callbackId}:${meta.action}:${meta.cardId}:${meta.version}:${userId}`;
    await removePlace(meta.cardId, { channel: meta.channelId, ts: meta.messageTs });
    placeRemoved = true;
    const receipt = await desk.actOnCard(actor, meta.cardId, {
      version: meta.version, action: meta.action,
      ...(typeof picked === "string" && picked && { reason_id: picked }),
      ...(note && { note }),
    }, key);
    log(receipt.outcome);
    const slack = {
      channelId: meta.channelId, threadTs: meta.threadTs, codeChannel: false, teamId, request,
      uploadFiles: () => Promise.reject(new Error("Steve's reason form uploads no files.")),
    } as unknown as SlackHandle;
    waitUntil(finishSettle(slack, {
      actor, userId, cardId: meta.cardId, version: meta.version, messageTs: meta.messageTs, receipt,
      line: settledLine(receipt), threadTs: meta.threadTs, digestTs: meta.digestTs,
    }));
    return { action: "clear" };
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    log(problem?.code ?? "desk_unavailable");
    if (placeRemoved && problem?.code !== "not_found") {
      await addPlace(meta.cardId, { channel: meta.channelId, ts: meta.messageTs, actor, ...(meta.digestTs && { digestTs: meta.digestTs }) });
    }
    switch (problem?.code) {
      case "invalid_reason":
        return errorAt(values[REASON_FORM.pickBlock] ? REASON_FORM.pickBlock : REASON_FORM.noteBlock, problem.message);
      case "invalid_request":
      case "refused":
      case "unknown_actor":
      case "stale":
        return errorAt(REASON_FORM.noteBlock, problem.message);
      case "not_found":
        return errorAt(REASON_FORM.noteBlock, "This card is no longer available to you.");
      default:
        return errorAt(REASON_FORM.noteBlock, "Steve could not reach the desk. Nothing was recorded. Try again.");
    }
  }
}
