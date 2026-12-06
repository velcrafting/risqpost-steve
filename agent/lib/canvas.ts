/**
 * Channel canvases that Steve keeps current (decisions 85 to 88). Steve finds a
 * channel's canvas again from Slack (`conversations.info`), so he keeps no map,
 * and rewrites the whole canvas each time from what the desk says now: a
 * canvas is a copy, never the record.
 */
import type { SlackHandle } from "eve/channels/slack";
import type { Person } from "./desk-types.ts";

type Request = SlackHandle["request"];

export const CANVAS_FOOTER = "Filed by Steve. Blessed by St. Eve.";

/** Canvas markdown treats these as formatting; show them as typed, on one line. */
export function escapeCanvas(text: string): string {
  return text.replace(/[\\`*_~#>[\]|<]/g, "\\$&").replace(/\s+/g, " ").trim();
}

/** A Slack user id from one of the desk's actors, if it is in this workspace. */
export function userOf(teamId: string, actor: string) {
  const [platform, team, user] = actor.split(":");
  return platform === "slack" && team === teamId && user && /^[UW][A-Z0-9]+$/.test(user) ? user : undefined;
}

/** A person in a canvas: a mention when the desk names their actor in this workspace, else their name. */
export function canvasPerson(person: Pick<Person, "display_name" | "actors"> | null | undefined, teamId: string): string {
  if (!person) return "—";
  const user = (person.actors ?? []).map(actor => userOf(teamId, actor)).find(Boolean);
  return user ? `![](@${user})` : escapeCanvas(person.display_name) || "—";
}

/** "14:30 UTC". */
export const clock = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

/** "in 25m", "in 2h 5m", "42m overdue". */
export function relative(iso: string, now: Date) {
  const minutes = Math.round((Date.parse(iso) - now.getTime()) / 60_000);
  const span = (value: number) => value >= 60 ? `${Math.floor(value / 60)}h${value % 60 ? ` ${value % 60}m` : ""}` : `${value}m`;
  return minutes >= 0 ? `in ${span(minutes)}` : `${span(-minutes)} overdue`;
}

/** The canvas a channel already has, from Slack. */
export async function channelCanvasId(request: Request, channel: string): Promise<string | undefined> {
  const info = await request("conversations.info", { channel }).catch(() => ({ ok: false }) as Record<string, unknown>);
  const properties = (info.channel as { properties?: { canvas?: { file_id?: string } } } | undefined)?.properties;
  const id = properties?.canvas?.file_id;
  return info.ok && typeof id === "string" && /^F[A-Z0-9]+$/.test(id) ? id : undefined;
}

export type CanvasWrite = { canvasId: string; created: boolean } | { problem: string };

/** Create the channel's canvas, or rewrite the one it has. One change per call, as Slack allows. */
export async function writeChannelCanvas(request: Request, channel: string, title: string, markdown: string): Promise<CanvasWrite> {
  const document_content = { type: "markdown", markdown };
  let canvasId = await channelCanvasId(request, channel);
  if (!canvasId) {
    const created = await request("conversations.canvases.create", { channel_id: channel, title, document_content })
      .catch(() => ({ ok: false, error: "unreachable" }) as Record<string, unknown>);
    if (created.ok && typeof created.canvas_id === "string") return { canvasId: created.canvas_id, created: true };
    if (created.error !== "channel_canvas_already_exists") return { problem: String(created.error ?? "unknown") };
    canvasId = await channelCanvasId(request, channel);
    if (!canvasId) return { problem: "channel_canvas_not_found" };
  }
  const edited = await request("canvases.edit", { canvas_id: canvasId, changes: [{ operation: "replace", document_content }] })
    .catch(() => ({ ok: false, error: "unreachable" }) as Record<string, unknown>);
  return edited.ok ? { canvasId, created: false } : { problem: String(edited.error ?? "unknown") };
}

/** A link that opens a canvas. */
export const canvasLink = (teamId: string, canvasId: string) => `https://app.slack.com/docs/${teamId}/${canvasId}`;
