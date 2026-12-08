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

/**
 * A person in a canvas, by the desk's name for them, as plain text. Steve
 * rewrites a canvas on every refresh, and Slack treats each mention in the new
 * copy as a fresh one, so a mention here would ping the same people again and
 * again. A person hears that a card waits on them once, from `alertOwner`.
 */
export function canvasPerson(person: Pick<Person, "display_name"> | null | undefined): string {
  return escapeCanvas(person?.display_name ?? "") || "—";
}

const SHORTCODES: Record<string, string> = {
  ":red_circle:": "🔴", ":large_orange_circle:": "🟠", ":large_green_circle:": "🟢", ":white_check_mark:": "✅",
};

/** Decision 99: a topic as Steve writes it. Slack answers with emoji as shortcodes, such as ":red_circle:". */
export const topicText = (topic: string | undefined) =>
  (topic ?? "").replace(/:(red_circle|large_orange_circle|large_green_circle|white_check_mark):/g, code => SHORTCODES[code] ?? code).trim();

/** "14:30 UTC". */
export const clock = (iso: string) => `${new Date(iso).toISOString().slice(11, 16)} UTC`;

/** Decision 98: "14:30 UTC" on the same day as `now`, "30 Nov 03:28 UTC" on another. */
export function dayClock(iso: string, now: Date) {
  const at = new Date(iso);
  if (at.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)) return clock(iso);
  return `${at.getUTCDate()} ${at.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })} ${clock(iso)}`;
}

/** A desk summary without the " · 06:47" it may end with, where the line already gives the time. */
export const withoutClock = (summary: string) => summary.replace(/\s*·\s*\d{1,2}:\d{2}(?:\s*UTC)?\s*$/, "");

/** "in 25m", "in 2h 5m", "42m overdue". */
export function relative(iso: string, now: Date) {
  const minutes = Math.round((Date.parse(iso) - now.getTime()) / 60_000);
  const span = (value: number) => value >= 60 ? `${Math.floor(value / 60)}h${value % 60 ? ` ${value % 60}m` : ""}` : `${value}m`;
  return minutes >= 0 ? `in ${span(minutes)}` : `${span(-minutes)} overdue`;
}

/**
 * The canvas a channel already has, from Slack. Slack now keeps channel
 * canvases as tabs (properties.tabs, several per channel) and may leave out
 * properties.canvas, so Steve finds his own by its tab label.
 */
export async function channelCanvasId(request: Request, channel: string, label?: string): Promise<string | undefined> {
  const info = await request("conversations.info", { channel }).catch(() => ({ ok: false }) as Record<string, unknown>);
  if (!info.ok) return undefined;
  type Tab = { type?: string; label?: string; data?: { file_id?: string } };
  const properties = (info.channel as { properties?: { canvas?: { file_id?: string }; tabs?: Tab[] } } | undefined)?.properties;
  const valid = (id: unknown): id is string => typeof id === "string" && /^F[A-Z0-9]+$/.test(id);
  const tabs = (properties?.tabs ?? []).filter(tab => tab.type === "canvas" && valid(tab.data?.file_id));
  const tab = label === undefined ? tabs[0] : tabs.find(entry => entry.label === label);
  if (tab) return tab.data!.file_id;
  const id = properties?.canvas?.file_id;
  // The one old-style channel canvas counts only when no tab names another.
  return valid(id) && (label === undefined || !tabs.length) ? id : undefined;
}

export type CanvasWrite = { canvasId: string; created: boolean } | { problem: string };

/**
 * Create the channel's canvas, or rewrite the one it has. One change per call,
 * as Slack allows. `find` names the tab to rewrite, the title by default.
 */
export async function writeChannelCanvas(request: Request, channel: string, title: string, markdown: string, { find = title } = {}): Promise<CanvasWrite> {
  const document_content = { type: "markdown", markdown };
  let canvasId = await channelCanvasId(request, channel, find);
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
