/**
 * Map P12: `/steve log` builds a canvas of the last 7 days of decisions the
 * person can see, from the desk's receipts. The desk stays the source of
 * truth: the canvas is a read-only copy, shared only with the person who asked.
 * No schedule: Steve keeps no list of people, so the log is made on request.
 */
import type { SlackHandle } from "eve/channels/slack";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Receipt } from "./desk-types.ts";
import { withoutClock } from "./canvas.ts";

export const LOG_DAYS = 7;
const DAY = 24 * 60 * 60_000;

/** Canvas markdown treats these as formatting; show them as typed. */
function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_~#>[\]|<]/g, "\\$&").replace(/\s+/g, " ").trim();
}

const ACTIONS: Record<Receipt["outcome"], string> = {
  done: "Decided",
  awaiting_approval: "Sent for approval",
  held: "Held",
  skipped: "Skipped",
  escalated: "Escalated",
  declined: "Declined",
  undone: "Undone",
};

/** The canvas body: one heading per UTC day, newest day first, one line per receipt. */
export function drawDecisionLog(receipts: Receipt[], titles: Map<string, string>, now: Date): string {
  const days = new Map<string, Receipt[]>();
  for (const receipt of [...receipts].sort((a, b) => b.at.localeCompare(a.at))) {
    const day = receipt.at.slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), receipt]);
  }
  const lines = [
    `Decisions you can see from the last ${LOG_DAYS} days, up to ${now.toISOString().slice(0, 16).replace("T", " ")} UTC. `
      + "The desk keeps the record; this is a copy.",
  ];
  for (const [day, list] of days) {
    lines.push("", `## ${day}`, "");
    for (const receipt of list) {
      const title = titles.get(receipt.card_id) ?? receipt.card_id;
      const next = receipt.next ? ` → ${escapeMarkdown(receipt.next.display_name)}` : "";
      // The desk's summary already says who did what; Steve adds the card and who has it next.
      lines.push(`- ${receipt.at.slice(11, 16)} UTC · **${escapeMarkdown(title)}** · ${ACTIONS[receipt.outcome]}${next}: ${escapeMarkdown(withoutClock(receipt.summary))}`);
    }
  }
  return lines.join("\n");
}

export type LogOutcome =
  | { kind: "created"; url: string }
  | { kind: "empty" }
  | { kind: "problem"; message: string; problem?: { code?: string } };

/** Build the canvas and share it, read-only, with the person who asked. */
export async function createDecisionLog(
  slack: Pick<SlackHandle, "request">,
  { actor, userId, teamId }: { actor: string; userId: string; teamId: string | undefined },
  now = new Date(),
): Promise<LogOutcome> {
  let receipts: Receipt[];
  try {
    ({ receipts } = await desk.listReceipts(actor, new Date(now.getTime() - LOG_DAYS * DAY)));
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    const known = problem?.code === "unknown_actor" || problem?.code === "refused";
    return { kind: "problem", message: known ? problem.message : "Steve could not reach the desk.", problem };
  }
  if (!receipts.length) return { kind: "empty" };

  const titles = new Map<string, string>();
  for (const cardId of new Set(receipts.map(receipt => receipt.card_id))) {
    try {
      titles.set(cardId, (await desk.getCard(actor, cardId)).title.trim() || cardId);
    } catch {
      // The card may be gone or out of view now; its id stands in.
    }
  }

  try {
    const created = await slack.request("canvases.create", {
      title: `Decisions, last ${LOG_DAYS} days · Steve`,
      document_content: { type: "markdown", markdown: drawDecisionLog(receipts, titles, now) },
    });
    const canvasId = typeof created.canvas_id === "string" ? created.canvas_id : undefined;
    if (!created.ok || !canvasId) return { kind: "problem", message: "Steve could not make the canvas." };
    const shared = await slack.request("canvases.access.set", {
      canvas_id: canvasId, access_level: "read", user_ids: [userId],
    });
    if (!shared.ok) return { kind: "problem", message: "Steve made the canvas but could not share it with you." };
    return { kind: "created", url: `https://app.slack.com/docs/${teamId ?? ""}/${canvasId}` };
  } catch {
    return { kind: "problem", message: "Steve could not make the canvas." };
  }
}
