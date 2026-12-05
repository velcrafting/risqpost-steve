/**
 * Map P14: the Edit form. A click on Edit opens Steve's own Slack modal with
 * the drafted wording in it. The person changes it and presses the submit
 * button: Steve asks the desk to check the wording, shows any failed check in
 * the form in the desk's own words, and files the decision only when every
 * check passes. No model runs. The person's own submit is the approval.
 *
 * eve hands the form's submit and cancel to `onView` (decision 77), which
 * passes them to `handleEditView`.
 */
import type {
  SlackHandle, SlackInteractionAction, SlackViewContext, SlackViewEvent, SlackViewResponse,
} from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { finishSettle, refreshCard } from "./card-actions.ts";
import { settledLine } from "./cards.ts";
import { addPlace, removePlace } from "./card-trail.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Card } from "./desk-types.ts";
import { isDirectMessage } from "./slack-post.ts";

export const EDIT_FORM = {
  callbackId: "steve.edit",
  blockId: "steve.edit.text",
  actionId: "text",
} as const;

/** Slack's limits: a modal title and button take 24 characters, an input 3,000. */
const TEXT_LIMIT = 3000;
const SLACK_TS = /^\d+\.\d+$/;

/** Where the card message is, so the submission can redraw it. Slack returns it unchanged. */
export interface FormMeta {
  cardId: string;
  version: string;
  channelId: string;
  messageTs: string;
  threadTs: string;
  digestTs?: string;
}

const plain = (text: string) => ({ type: "plain_text", text, emoji: true });
const clip = (text: string, limit: number) => text.length > limit ? text.slice(0, limit - 1) + "…" : text;

export function drawEditForm(card: Pick<Card, "title" | "item" | "choices">, meta: FormMeta) {
  const draft = card.choices[0]?.text ?? "";
  const quoted = card.item?.text?.trim();
  return {
    type: "modal",
    callback_id: EDIT_FORM.callbackId,
    private_metadata: JSON.stringify({
      c: meta.cardId, v: meta.version, ch: meta.channelId, m: meta.messageTs, t: meta.threadTs,
      ...(meta.digestTs && { d: meta.digestTs }),
    }),
    title: plain("Edit the answer"),
    submit: plain("Check and approve"),
    close: plain("Cancel"),
    // Decision 75: Slack says when the form is cancelled, so Steve releases the card.
    notify_on_close: true,
    blocks: [
      { type: "section", text: plain(clip(card.title.trim() || "Decision", 3000)) },
      ...(quoted ? [{ type: "context", elements: [plain(clip(quoted, 2000))] }] : []),
      {
        type: "input",
        block_id: EDIT_FORM.blockId,
        label: plain("Your wording"),
        element: {
          type: "plain_text_input",
          action_id: EDIT_FORM.actionId,
          multiline: true,
          max_length: TEXT_LIMIT,
          ...(draft && { initial_value: clip(draft, TEXT_LIMIT) }),
        },
        hint: plain("Steve checks it against the desk's rules before anything is filed."),
      },
    ],
  };
}

export function decodeFormMeta(value: unknown): FormMeta | null {
  if (typeof value !== "string") return null;
  try {
    const m = JSON.parse(value) as Record<string, unknown> | null;
    if (typeof m?.c !== "string" || !m.c || typeof m.v !== "string") return null;
    if (typeof m.ch !== "string" || !isDirectMessage(m.ch)) return null;
    if (typeof m.m !== "string" || !SLACK_TS.test(m.m) || typeof m.t !== "string" || !SLACK_TS.test(m.t)) return null;
    if (m.d !== undefined && (typeof m.d !== "string" || !SLACK_TS.test(m.d))) return null;
    return {
      cardId: m.c, version: m.v, channelId: m.ch, messageTs: m.m, threadTs: m.t,
      ...(typeof m.d === "string" && { digestTs: m.d }),
    };
  } catch {
    return null;
  }
}

/**
 * Open the form for a click on Edit. Returns false when Slack refused it, so the
 * caller can say so. Only in a DM: the form redraws the card where it was clicked.
 */
export async function openEditForm(
  slack: Pick<SlackHandle, "request" | "channelId" | "threadTs">,
  action: Pick<SlackInteractionAction, "triggerId" | "messageTs">,
  card: Pick<Card, "title" | "item" | "choices">,
  ref: { cardId: string; version: string; digestTs?: string },
) {
  if (!action.triggerId || !action.messageTs || !isDirectMessage(slack.channelId)) return false;
  const view = drawEditForm(card, {
    cardId: ref.cardId, version: ref.version, channelId: slack.channelId,
    messageTs: action.messageTs, threadTs: slack.threadTs || action.messageTs, digestTs: ref.digestTs,
  });
  try {
    const opened = await slack.request("views.open", { trigger_id: action.triggerId, view });
    return opened.ok === true;
  } catch {
    return false;
  }
}

/** What Slack gets back for a submission: close the form, or show an error under the wording. */
export type FormResponse = { action: "clear" } | { action: "errors"; errors: Record<string, string> };

const formError = (message: string): FormResponse =>
  ({ action: "errors", errors: { [EDIT_FORM.blockId]: clip(message, 1000) } });

interface Submission {
  user?: { id?: unknown; team_id?: unknown };
  team?: { id?: unknown } | null;
  view?: {
    callback_id?: unknown;
    private_metadata?: unknown;
    state?: { values?: Record<string, Record<string, { value?: unknown }>> };
  };
}

type FormOptions = { waitUntil: (task: Promise<unknown>) => void; request: SlackHandle["request"] };

/** eve's `onView`: the Edit form's submit and cancel. Other views are not Steve's. */
export async function handleEditView(event: SlackViewEvent, ctx: SlackViewContext): Promise<SlackViewResponse | void> {
  if (event.callbackId !== EDIT_FORM.callbackId) return;
  const options: FormOptions = { waitUntil: ctx.waitUntil, request: ctx.slack.request };
  if (event.type === "close") return handleEditClosed(event.raw as Submission, options);
  return handleEditSubmission(event.raw as Submission, options);
}

/**
 * Decision 75: the person cancelled the form. Release their claim and redraw
 * the card, after Slack has its answer. A claim also lapses on its own.
 */
export function handleEditClosed(
  payload: Submission,
  { waitUntil, request }: FormOptions,
) {
  const meta = decodeFormMeta(payload.view?.private_metadata);
  const userId = typeof payload.user?.id === "string" ? payload.user.id : "";
  const teamId = typeof payload.user?.team_id === "string" ? payload.user.team_id
    : typeof payload.team?.id === "string" ? payload.team.id : undefined;
  if (!meta) return;
  let actor: string;
  try {
    actor = actorFromSlack(teamId, userId);
  } catch {
    return;
  }
  const slack = { channelId: meta.channelId, threadTs: meta.threadTs, codeChannel: false, teamId, request } as SlackHandle;
  waitUntil((async () => {
    try {
      await desk.releaseCard(actor, meta.cardId);
      console.info("Edit form", { cardId: meta.cardId, outcome: "released" });
    } catch (error) {
      console.info("Edit form", { cardId: meta.cardId, outcome: error instanceof DeskProblem ? error.problem.code : "desk_unavailable" });
    }
    await refreshCard(slack, meta.messageTs, actor, meta.cardId, meta.digestTs);
  })());
}

/**
 * Check, then file, the person's wording. Slack waits up to 3 seconds for the
 * answer; the card is redrawn after that, through `waitUntil`.
 */
export async function handleEditSubmission(
  payload: Submission,
  { waitUntil, request }: FormOptions,
): Promise<FormResponse> {
  const meta = decodeFormMeta(payload.view?.private_metadata);
  const userId = typeof payload.user?.id === "string" ? payload.user.id : "";
  const teamId = typeof payload.user?.team_id === "string" ? payload.user.team_id
    : typeof payload.team?.id === "string" ? payload.team.id : undefined;
  const raw = payload.view?.state?.values?.[EDIT_FORM.blockId]?.[EDIT_FORM.actionId]?.value;
  const text = typeof raw === "string" ? raw.trim() : "";
  const log = (outcome: string) => console.info("Edit form", { cardId: meta?.cardId, outcome });
  if (!meta) {
    log("invalid_form");
    return formError("Steve could not read this form. Close it and click Edit again.");
  }
  if (!text) return formError("Write the wording first.");

  let actor: string;
  try {
    actor = actorFromSlack(teamId, userId);
  } catch {
    log("invalid_identity");
    return formError("Steve could not verify your Slack identity. Nothing was recorded.");
  }

  let placeRemoved = false;
  try {
    const result = await desk.checkEdit(actor, meta.cardId, text);
    if (!result.ok) {
      log("checks_failed");
      const failed = result.checks.filter(check => !check.passed).map(check => check.message);
      return formError(failed.length ? failed.join("\n") : "The desk did not accept this wording.");
    }
    const key = `${EDIT_FORM.callbackId}:${meta.cardId}:${meta.version}:${userId}:${hash(text)}`;
    // Decision 79: the card message is about to settle, so a change event must not redraw it.
    await removePlace(meta.cardId, { channel: meta.channelId, ts: meta.messageTs });
    placeRemoved = true;
    const receipt = await desk.decideCard(actor, meta.cardId, { version: meta.version, text }, key);
    log(receipt.outcome);
    const slack: SlackHandle = {
      channelId: meta.channelId, threadTs: meta.threadTs, codeChannel: false, teamId, request,
      uploadFiles: () => Promise.reject(new Error("Steve's Edit form uploads no files.")),
    } as SlackHandle;
    waitUntil(finishSettle(slack, {
      actor, userId, cardId: meta.cardId, version: meta.version, messageTs: meta.messageTs, receipt,
      line: settledLine(receipt).replace("Approved by you", "Your wording, approved by you"),
      threadTs: meta.threadTs, digestTs: meta.digestTs,
    }));
    return { action: "clear" };
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    log(problem?.code ?? "desk_unavailable");
    if (placeRemoved && problem?.code !== "not_found") {
      await addPlace(meta.cardId, { channel: meta.channelId, ts: meta.messageTs, actor, ...(meta.digestTs && { digestTs: meta.digestTs }) });
    }
    switch (problem?.code) {
      case "refused":
      case "unknown_actor":
      case "stale":
        return formError(problem.message);
      case "not_found":
        return formError("This card is no longer available to you.");
      default:
        return formError("Steve could not reach the desk. Nothing was recorded. Try again.");
    }
  }
}

/** A short, stable fingerprint of the wording, so a retried submission files once. */
function hash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}
