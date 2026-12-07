/**
 * Decision 94: cards as Slack Work Objects.
 *
 * A card link unfurls as a task entity (`chat.unfurl` with `metadata`). In the
 * sharer's own DM the entity carries the card's title, status and due time;
 * anywhere else only that a decision is on the desk (the channel-first rule).
 * Opening it asks Steve for details (`entity_details_requested`): he asks the
 * desk as the person who opened it, so each person sees only what the desk
 * shows them, and answers with `entity.presentDetails`: the full card, its
 * history and, where the desk allows it, an editable wording. Saving an edit is
 * the person's own approval: the desk checks the wording, then files it.
 *
 * On only with `STEVE_WORK_OBJECTS=1`, since Slack needs the app's Work Object
 * previews turned on and the event subscribed. No model runs.
 */
import type { SlackInboundEventContext, SlackViewContext, SlackViewResponse, SlackViewSubmitEvent } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { userOf } from "./canvas.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Card, Receipt } from "./desk-types.ts";

export const ENTITY_TYPE = "slack#/entities/task";
/** Decision 99: Slack takes only letters, digits and - _ : ! / = here, so no dot. */
export const REF_TYPE = "steve:card";
export const WORDING = "wording";
const TEXT_LIMIT = 3000;

export const workObjectsOn = () => process.env.STEVE_WORK_OBJECTS === "1";

/** A submit from a Work Object's flexpane rather than one of Steve's own forms. */
export const isEntityView = (raw: Record<string, unknown>) => (raw.view as { type?: unknown } | undefined)?.type === "entity_detail";

const STATE_LABELS: Record<Card["state"], string> = {
  waiting: "Waiting", awaiting_approval: "Waiting for a second approval", held: "On hold", done: "Done",
};
const clip = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

type Entity = Record<string, unknown>;

/** The entity for a card link. Full only where the card may show (the sharer's own DM). */
export function cardEntity(card: Card, url: string, { full }: { full: boolean }): Entity {
  const base = { app_unfurl_url: url, url, external_ref: { id: card.id, type: REF_TYPE }, entity_type: ENTITY_TYPE };
  if (!full) {
    return { ...base, entity_payload: { attributes: { title: { text: "A decision on the desk" }, display_type: "Decision" },
      fields: {}, custom_fields: [{ key: "note", label: "Note", type: "string", value: "Open it to see it, if it's yours to see." }] } };
  }
  return { ...base, entity_payload: {
    attributes: { title: { text: clip(card.title.trim() || "Decision", 250) }, display_id: card.id, display_type: "Decision" },
    fields: {
      status: { value: STATE_LABELS[card.state] },
      ...(card.due_at && { due_date: { value: card.due_at.slice(0, 10), type: "slack#/types/date" } }),
      ...(card.priority === "urgent" && { priority: { value: "Urgent" } }),
    },
    custom_fields: card.group.trim() ? [{ key: "group", label: "Group", type: "string", value: card.group }] : [],
  } };
}

function historyLine(receipt: Receipt) {
  return `${receipt.at.slice(0, 16).replace("T", " ")} UTC · ${receipt.summary}`;
}

/** The flexpane: the full card as the desk shows it to this person, its history, and an edit where allowed. */
export function cardDetails(card: Card, history: Receipt[], teamId: string): Entity {
  const owner = card.waiting_on?.actors?.map(actor => userOf(teamId, actor)).find(Boolean);
  const draft = card.choices[0]?.text ?? "";
  const editable = card.allowed.includes("edit") || card.allowed.includes("decide") && card.choices.length > 0;
  return {
    entity_type: ENTITY_TYPE,
    external_ref: { id: card.id, type: REF_TYPE },
    ...(card.link && { url: card.link }),
    entity_payload: {
      attributes: { title: { text: clip(card.title.trim() || "Decision", 250) }, display_id: card.id, display_type: "Decision" },
      fields: {
        status: { value: STATE_LABELS[card.state] },
        ...(card.due_at && { due_date: { value: card.due_at.slice(0, 10), type: "slack#/types/date" } }),
        ...(owner && { assignee: { type: "slack#/types/user", user: { user_id: owner } } }),
        description: { value: clip(card.item.text, TEXT_LIMIT), format: "markdown" },
      },
      custom_fields: [
        { key: "why", label: "Why it's here", type: "string", value: clip(card.why, TEXT_LIMIT) },
        ...(draft ? [{ key: WORDING, label: "Wording", type: "string", value: clip(draft, TEXT_LIMIT),
          ...(editable && { edit: { enabled: true, text: { min_length: 1, max_length: TEXT_LIMIT } } }) }] : []),
        ...(card.held_reason ? [{ key: "held", label: "On hold", type: "string", value: card.held_reason }] : []),
        { key: "history", label: "History", type: "string",
          value: history.length ? clip(history.slice(-8).map(historyLine).join("\n"), TEXT_LIMIT) : "Nothing yet." },
      ],
    },
  };
}

type DetailsEvent = {
  type?: string; user?: unknown; trigger_id?: unknown; external_ref?: { id?: unknown; type?: unknown };
};

/** `entity_details_requested`: the flexpane for whoever opened it. Returns `true` when the event was one. */
export async function handleEntityDetails(ctx: SlackInboundEventContext): Promise<boolean> {
  const event = ctx.envelope.event as DetailsEvent;
  if (event.type !== "entity_details_requested") return false;
  if (typeof event.trigger_id !== "string" || typeof event.user !== "string" || event.external_ref?.type !== REF_TYPE
      || typeof event.external_ref.id !== "string") return true;
  const cardId = event.external_ref.id;
  const teamId = ctx.envelope.team_id ?? "";
  let answer: Record<string, unknown>;
  try {
    const actor = actorFromSlack(teamId, event.user);
    const card = await desk.getCard(actor, cardId);
    const history = await desk.listActivity(actor, cardId).then(answer => answer.receipts, () => [] as Receipt[]);
    answer = { metadata: cardDetails(card, history, teamId) };
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    answer = { error: { status: "restricted", custom_title: "Not yours to see",
      custom_message: problem?.code === "unknown_actor" ? problem.message : "The desk shows this card only to the people it is for." } };
  }
  const sent = await ctx.slack.request("entity.presentDetails", { trigger_id: event.trigger_id, ...answer }).catch(() => ({ ok: false }));
  console.info("Work object", { shown: "metadata" in answer, sent: sent.ok === true });
  return true;
}

type EntityView = {
  type?: string; external_ref?: { id?: unknown; type?: unknown }; entity_url?: unknown;
  state?: { values?: Record<string, Record<string, { value?: unknown }>> };
};

/** A saved edit in the flexpane: the desk checks the wording and files it. A refusal stays on the field. */
export async function handleEntityEdit(event: SlackViewSubmitEvent, { slack }: SlackViewContext): Promise<SlackViewResponse | void> {
  const view = (event.raw.view ?? {}) as EntityView;
  const fail = (message: string): SlackViewResponse => ({ action: "errors", errors: { [WORDING]: clip(message, 150) } });
  const cardId = view.external_ref?.type === REF_TYPE && typeof view.external_ref.id === "string" ? view.external_ref.id : undefined;
  const raw = view.state?.values?.[WORDING]?.[`${WORDING}.input`]?.value;
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!cardId) return fail("Steve could not tell which card this is.");
  if (!text) return fail("Write the wording first.");
  let actor: string;
  try {
    actor = actorFromSlack(event.teamId ?? slack.teamId ?? "", event.user.id);
  } catch {
    return fail("Steve could not verify your Slack identity. Nothing was recorded.");
  }
  try {
    const card = await desk.getCard(actor, cardId);
    const checked = await desk.checkEdit(actor, cardId, text);
    if (!checked.ok) {
      const failed = checked.checks.filter(check => !check.passed).map(check => check.message);
      return fail(failed.join(" ") || "The desk did not accept this wording.");
    }
    const receipt = await desk.decideCard(actor, cardId, { version: card.version, text }, `work-object:${cardId}:${card.version}:${event.user.id}:${text.length}`);
    console.info("Work object edit", { outcome: receipt.outcome });
    return { action: "clear" };
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    return fail(problem && problem.code !== "invalid_request" ? problem.message : "Steve could not reach the desk. Try again.");
  }
}
