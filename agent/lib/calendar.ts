/**
 * Decision 93: the desk's schedule as a Slack List per space, and
 * `/steve calendar` to approve or move an item.
 *
 * The desk owns the schedule. Steve keeps one list per space named
 * "<the desk's title> · <space label>", shares it with that space's rooms and
 * bookmarks it in Steve's HQ; the bookmark is how he finds it again (no state).
 * Lists send no events, so the list only shows the desk: changes go through
 * Steve's buttons, each one the person's own approval, straight to the desk.
 * No model runs.
 */
import type { SlackHandle, SlackInteractionAction, SlackInteractionContext, SlackViewContext, SlackViewResponse, SlackViewSubmitEvent } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { userOf } from "./canvas.ts";
import { drawRefusal, escapeSlack, type Drawn } from "./cards.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Schedule, ScheduledItem, ScheduleSpace } from "./desk-types.ts";
import { findHub } from "./hub.ts";
import { call, deskRooms, roomChannels, whoAmI } from "./room-slack.ts";
import { respondVia, sendToDm } from "./slack-post.ts";

type Request = SlackHandle["request"];

export const CALENDAR_ACTIONS = { approve: "steve.calendar.approve", reschedule: "steve.calendar.reschedule" } as const;
export const CALENDAR_FORM = {
  callbackId: "steve.calendar.move", dayBlock: "day", dayAction: "picked", timeBlock: "time", timeAction: "picked",
} as const;

const STATUS: Record<ScheduledItem["status"], { label: string; color: string; mark: string }> = {
  waiting: { label: "Needs approval", color: "yellow", mark: "🟡" },
  approved: { label: "Approved", color: "green", mark: "🟢" },
  done: { label: "Done", color: "gray", mark: "⚪" },
};

/** The list's columns. Lists have no time of day, so the time is text beside the date. */
export const COLUMNS = [
  { key: "item", name: "Item", type: "text", is_primary_column: true },
  { key: "where", name: "Where", type: "text" },
  { key: "day", name: "Day", type: "date" },
  { key: "time", name: "Time", type: "text" },
  { key: "status", name: "Status", type: "select", options: { format: "single_select",
    choices: Object.entries(STATUS).map(([value, { label, color }]) => ({ value, label, color })) } },
  { key: "owner", name: "Owner", type: "user", options: { format: "single_entity" } },
  { key: "desk_id", name: "Desk id", type: "text" },
] as const;
type ColumnKey = typeof COLUMNS[number]["key"];

export const listName = (title: string, label: string) => `${title} · ${label}`;
export const listLink = (teamId: string, listId: string) => `https://app.slack.com/lists/${teamId}/${listId}`;
const listIdFrom = (link: string | undefined) => link ? /\/lists\/[^/]+\/([A-Z0-9]+)/.exec(link)?.[1] : undefined;

const day = (at: string) => at.slice(0, 10);
const time = (at: string) => `${at.slice(11, 16)} UTC`;
const rich = (text: string) => [{ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text }] }] }];

type Field = { column_id?: string; key?: string; value?: unknown; text?: unknown; rich_text?: unknown; select?: unknown; date?: unknown; user?: unknown };

/** A cell's value as text, whichever way Slack spells it. */
function fieldText(field: Field | undefined): string {
  if (!field) return "";
  for (const kind of ["select", "date", "user"] as const) {
    const value = field[kind];
    if (Array.isArray(value) && value.length) return String(value[0]);
  }
  if (typeof field.text === "string") return field.text;
  const blocks = field.rich_text as { elements?: { elements?: { text?: string }[] }[] }[] | undefined;
  if (Array.isArray(blocks)) return blocks.flatMap(block => block.elements ?? []).flatMap(section => section.elements ?? []).map(element => element.text ?? "").join("");
  return typeof field.value === "string" ? field.value : "";
}

/** What each column should hold for an item. */
function wanted(item: ScheduledItem, teamId: string): Partial<Record<ColumnKey, { text: string; cell: Record<string, unknown> }>> {
  const owner = item.owner ? userOf(teamId, item.owner) : undefined;
  return {
    item: { text: item.title, cell: { rich_text: rich(item.title) } },
    where: { text: item.where, cell: { rich_text: rich(item.where) } },
    day: { text: day(item.at), cell: { date: [day(item.at)] } },
    time: { text: time(item.at), cell: { rich_text: rich(time(item.at)) } },
    status: { text: item.status, cell: { select: [item.status] } },
    ...(owner && { owner: { text: owner, cell: { user: [owner] } } }),
    desk_id: { text: item.id, cell: { rich_text: rich(item.id) } },
  };
}

export type ListOutcome = "created" | "updated" | "current" | "unavailable" | "failed";
export type ListResult = { space: string; name: string; outcome: ListOutcome; list?: string; added: number; changed: number };

const unavailable = (error: unknown) => /paid|plan|not_allowed|not_enabled|restricted|missing_scope|unknown_method/.test(String(error ?? ""));

type Columns = Map<string, string>;

function columnsFrom(schema: unknown): Columns {
  return new Map((Array.isArray(schema) ? schema as { key?: string; id?: string }[] : [])
    .flatMap(column => typeof column.key === "string" && typeof column.id === "string" ? [[column.key, column.id] as const] : []));
}

/** Make the space's list: share it with the space's rooms and the HQ, and bookmark it there. */
async function makeList(request: Request, name: string, rooms: string[], hub: string, teamId: string, bookmark?: string) {
  const made = await call(request, "slackLists.create", { name, schema: COLUMNS });
  if (!made.ok || typeof made.list_id !== "string") return { problem: unavailable(made.error) ? "unavailable" as const : "failed" as const };
  const listId = made.list_id;
  // Decision 95: the HQ too, since its bookmark is how people open the list.
  await call(request, "slackLists.access.set", { list_id: listId, access_level: "read", channel_ids: [...new Set([...rooms, hub])] });
  const link = listLink(teamId, listId);
  await (bookmark
    ? call(request, "bookmarks.edit", { channel_id: hub, bookmark_id: bookmark, link })
    : call(request, "bookmarks.add", { channel_id: hub, title: name, type: "link", link, emoji: ":spiral_calendar_pad:" }));
  return { listId, columns: columnsFrom((made.list_metadata as { schema?: unknown } | undefined)?.schema) };
}

/** Keep one space's list in step with the desk. Never throws. */
async function syncList(request: Request, { schedule, space, items, hub, marks, teamId, rooms }: {
  schedule: Schedule; space: ScheduleSpace; items: ScheduledItem[]; hub: string;
  marks: { id: string; title: string; link?: string }[]; teamId: string; rooms: string[];
}): Promise<ListResult> {
  const name = listName(schedule.title, space.label);
  const result: ListResult = { space: space.label, name, outcome: "current", added: 0, changed: 0 };
  try {
    const mark = marks.find(entry => entry.title === name);
    let listId = listIdFrom(mark?.link);
    let columns: Columns = new Map();
    let read = listId ? await call(request, "slackLists.items.list", { list_id: listId, include_list: true, limit: 1000 }) : undefined;
    if (!listId || read?.ok === false && read.error === "list_not_found") {
      const made = await makeList(request, name, rooms, hub, teamId, mark?.id);
      if ("problem" in made) return { ...result, outcome: made.problem! };
      ({ listId, columns } = made);
      result.outcome = "created";
      read = { ok: true, items: [] };
    }
    if (!read?.ok) return { ...result, list: listId, outcome: "failed" };
    result.list = listId;
    // Decision 97: a list made before decision 95 was shared with its rooms only; give the HQ read access too.
    if (result.outcome !== "created") await call(request, "slackLists.access.set", { list_id: listId, access_level: "read", channel_ids: [...new Set([...rooms, hub])] });
    const rows = (read.items as { id: string; fields?: Field[] }[] | undefined) ?? [];
    if (!columns.size) columns = columnsFrom((read.list as { list_metadata?: { schema?: unknown } } | undefined)?.list_metadata?.schema);
    if (!columns.size) {
      // Older answers carry no schema: take the column ids from the rows.
      for (const field of rows.flatMap(row => row.fields ?? [])) if (field.key && field.column_id) columns.set(field.key, field.column_id);
    }
    if (COLUMNS.some(column => column.key !== "owner" && !columns.has(column.key))) return { ...result, outcome: "failed" };
    const idColumn = columns.get("desk_id")!;
    const byDeskId = new Map(rows.map(row => [fieldText(row.fields?.find(field => field.column_id === idColumn)), row]));
    for (const item of items) {
      const want = wanted(item, teamId);
      const row = byDeskId.get(item.id);
      if (!row) {
        const initial = Object.entries(want).map(([key, value]) => ({ column_id: columns.get(key), ...value!.cell })).filter(cell => cell.column_id);
        const added = await call(request, "slackLists.items.create", { list_id: listId, initial_fields: initial });
        if (added.ok) result.added++;
        continue;
      }
      const cells = Object.entries(want).flatMap(([key, value]) => {
        const column = columns.get(key);
        if (!column || fieldText(row.fields?.find(field => field.column_id === column)) === value!.text) return [];
        return [{ row_id: row.id, column_id: column, ...value!.cell }];
      });
      if (!cells.length) continue;
      const updated = await call(request, "slackLists.items.update", { list_id: listId, cells });
      if (updated.ok) result.changed++;
    }
    if (result.outcome === "current" && (result.added || result.changed)) result.outcome = "updated";
    return result;
  } catch {
    return { ...result, outcome: "failed" };
  }
}

/**
 * Keep every space's list in step with the desk's schedule. "none" when the
 * desk keeps no schedule, "no_hub" before Steve's HQ exists. Never throws.
 */
export async function syncCalendars(request: Request): Promise<ListResult[] | "none" | "no_hub" | "failed"> {
  try {
    let schedule: Schedule;
    try {
      schedule = await desk.listSchedule();
    } catch (error) {
      if (error instanceof DeskProblem && error.status === 404) return "none";
      throw error;
    }
    const hub = await findHub(request);
    if (!hub) return "no_hub";
    const me = await whoAmI(request);
    const rooms = (await deskRooms()) ?? [];
    const channels = await roomChannels(request);
    const listed = await call(request, "bookmarks.list", { channel_id: hub });
    const marks = listed.ok ? (listed.bookmarks as { id: string; title: string; link?: string }[] | undefined) ?? [] : [];
    const results: ListResult[] = [];
    for (const space of schedule.spaces) {
      const items = schedule.items.filter(item => item.space === space.id);
      if (!items.length) continue;
      const spaceRooms = rooms.filter(room => room.space === space.id).flatMap(room => channels.get(room.name) ?? []);
      const result = await syncList(request, { schedule, space, items, hub, marks, teamId: me.teamId, rooms: spaceRooms });
      results.push(result);
      // Lists are for paid plans: on a free workspace the rest would fail the same way.
      if (result.outcome === "unavailable") break;
    }
    console.info("Calendars", { lists: results.map(({ outcome }) => outcome) });
    return results;
  } catch {
    console.warn("Calendars", { outcome: "failed" });
    return "failed";
  }
}

/** One line of the progress message for `/steve connect`. */
export function calendarSummary(outcome: Awaited<ReturnType<typeof syncCalendars>>) {
  if (outcome === "none") return { state: "done" as const, detail: "the desk keeps no schedule" };
  if (outcome === "no_hub" || outcome === "failed") return { state: "failed" as const, detail: "not this time; `/steve calendar` still works" };
  if (outcome.some(result => result.outcome === "unavailable")) return { state: "done" as const, detail: "Slack Lists need a paid plan; `/steve calendar` still works" };
  const ok = outcome.filter(result => result.outcome !== "failed");
  return { state: ok.length === outcome.length ? "done" as const : "failed" as const, detail: ok.map(result => escapeSlack(result.name)).join(", ") || "nothing scheduled" };
}

const plain = (text: string, max = 75) => ({ type: "plain_text", text: text.length > max ? `${text.slice(0, max - 1)}…` : text, emoji: true });
const when = (at: string) => `${day(at)} ${time(at)}`;

/** The person's view of the next days: one line per item, Approve where it waits, Reschedule on each. */
export function drawCalendar(schedule: Schedule, now = new Date(), days = 7): Drawn {
  const until = now.getTime() + days * 86_400_000;
  const soon = schedule.items.filter(item => item.status !== "done" && Date.parse(item.at) <= until);
  const spaces = new Map(schedule.spaces.map(space => [space.id, space.label]));
  const blocks: Record<string, unknown>[] = [{ type: "section", text: { type: "mrkdwn", text:
    `🗓️ *${escapeSlack(schedule.title)}: the next ${days} days.* ${soon.length ? `${soon.length} scheduled.` : "Nothing scheduled."}` } }];
  for (const item of soon.slice(0, 20)) {
    const status = STATUS[item.status];
    const value = JSON.stringify({ id: item.id, version: item.version, at: item.at });
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: `${status.mark} *${escapeSlack(item.title)}*\n${escapeSlack(spaces.get(item.space) ?? item.space)} · ${escapeSlack(item.where)} · ${when(item.at)} · ${status.label}${item.owner_name ? ` · ${escapeSlack(item.owner_name)}` : ""}` },
    }, {
      type: "actions",
      elements: [
        ...(item.status === "waiting" ? [{ type: "button", style: "primary", action_id: CALENDAR_ACTIONS.approve, text: plain("Approve"), value }] : []),
        { type: "button", action_id: CALENDAR_ACTIONS.reschedule, text: plain("Reschedule"), value },
      ],
    });
  }
  blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: "The shared lists live in Steve's HQ. The desk decides who may approve or move an item." }] });
  return { blocks: blocks.slice(0, 50) as Drawn["blocks"], fallbackText: `${schedule.title}: ${soon.length} scheduled.` };
}

const note = (mrkdwn: string): Drawn => ({ blocks: [{ type: "section", text: { type: "mrkdwn", text: mrkdwn } }], fallbackText: mrkdwn });

/** `/steve calendar`: the next days in the person's DM, where the buttons work. */
export async function calendarCommand(slack: Pick<SlackHandle, "request">, { userId }: { userId: string }, now = new Date()): Promise<Drawn> {
  let schedule: Schedule;
  try {
    schedule = await desk.listSchedule();
  } catch (error) {
    if (error instanceof DeskProblem && error.status === 404) return note("This desk keeps no schedule.");
    return drawRefusal("Steve could not reach the desk.");
  }
  const sent = await sendToDm(slack, userId, drawCalendar(schedule, now));
  return sent ? note(`🗓️ ${escapeSlack(schedule.title)} is in your DM with Steve.`) : drawRefusal("Steve could not send it to your DM.");
}

type Picked = { id: string; version: string; at: string };

function parsePicked(value: string | undefined): Picked | undefined {
  try {
    const picked = JSON.parse(value ?? "") as Partial<Picked>;
    return typeof picked.id === "string" && typeof picked.version === "string" && typeof picked.at === "string" ? picked as Picked : undefined;
  } catch {
    return undefined;
  }
}

function problemWords(error: unknown) {
  const problem = error instanceof DeskProblem ? error.problem : undefined;
  return problem && (problem.code !== "invalid_request" || problem.message) ? problem.message : "Steve could not reach the desk. Try again.";
}

/** The reschedule form: a date and a time, starting from the item's own. */
export function drawMoveForm(item: Picked) {
  return {
    type: "modal",
    callback_id: CALENDAR_FORM.callbackId,
    private_metadata: JSON.stringify({ id: item.id, version: item.version }),
    title: plain("Reschedule", 24),
    submit: plain("Move it", 24),
    close: plain("Cancel", 24),
    blocks: [
      { type: "input", block_id: CALENDAR_FORM.dayBlock, label: plain("Day (UTC)"),
        element: { type: "datepicker", action_id: CALENDAR_FORM.dayAction, initial_date: day(item.at) } },
      { type: "input", block_id: CALENDAR_FORM.timeBlock, label: plain("Time (UTC)"),
        element: { type: "timepicker", action_id: CALENDAR_FORM.timeAction, initial_time: item.at.slice(11, 16), timezone: "UTC" } },
      { type: "context", elements: [{ type: "mrkdwn", text: "The desk decides. Steve updates the shared list when it says yes." }] },
    ],
  };
}

/** Approve and Reschedule. Returns `true` when the click was one of them. */
export async function handleCalendarAction(action: SlackInteractionAction, { slack }: SlackInteractionContext): Promise<boolean> {
  if (action.actionId !== CALENDAR_ACTIONS.approve && action.actionId !== CALENDAR_ACTIONS.reschedule) return false;
  const picked = parsePicked(action.value);
  if (!picked) {
    await respondVia(action.responseUrl, drawRefusal("Steve could not read that item. Run `/steve calendar` again."));
    return true;
  }
  if (action.actionId === CALENDAR_ACTIONS.reschedule) {
    const opened = action.triggerId ? await call(slack.request, "views.open", { trigger_id: action.triggerId, view: drawMoveForm(picked) }) : { ok: false };
    if (!opened.ok) await respondVia(action.responseUrl, drawRefusal("Slack did not open the form. Try again."));
    return true;
  }
  let reply: Drawn;
  let changed = false;
  try {
    const actor = actorFromSlack(slack.teamId, action.user.id);
    const item = await desk.actOnScheduled(actor, picked.id, { action: "approve", version: picked.version },
      `calendar:approve:${picked.id}:${picked.version}:${action.user.id}`);
    reply = note(`✅ *${escapeSlack(item.title)}* is approved for ${when(item.at)}.`);
    changed = true;
  } catch (error) {
    reply = drawRefusal(problemWords(error));
  }
  await respondVia(action.responseUrl, reply);
  if (changed) await syncCalendars(slack.request);
  return true;
}

/** The reschedule form's submit: the desk decides; a refusal stays in the form. */
export async function handleMoveView(event: SlackViewSubmitEvent, { slack, waitUntil }: SlackViewContext): Promise<SlackViewResponse | void> {
  const fail = (block: string, message: string): SlackViewResponse => ({ action: "errors", errors: { [block]: message.slice(0, 150) } });
  let item: { id?: unknown; version?: unknown } = {};
  try {
    item = JSON.parse(event.privateMetadata ?? "{}");
  } catch {
    // Handled below.
  }
  if (typeof item.id !== "string" || typeof item.version !== "string") return fail(CALENDAR_FORM.dayBlock, "Steve lost track of this item. Run `/steve calendar` again.");
  const values = ((event.raw.view ?? {}) as { state?: { values?: Record<string, Record<string, { selected_date?: string; selected_time?: string }>> } }).state?.values ?? {};
  const picked = values[CALENDAR_FORM.dayBlock]?.[CALENDAR_FORM.dayAction]?.selected_date;
  const at = values[CALENDAR_FORM.timeBlock]?.[CALENDAR_FORM.timeAction]?.selected_time;
  if (!picked || !/^\d{4}-\d{2}-\d{2}$/.test(picked)) return fail(CALENDAR_FORM.dayBlock, "Pick a day.");
  if (!at || !/^\d{2}:\d{2}$/.test(at)) return fail(CALENDAR_FORM.timeBlock, "Pick a time.");
  let actor: string;
  try {
    actor = actorFromSlack(event.teamId ?? slack.teamId ?? "", event.user.id);
  } catch {
    return fail(CALENDAR_FORM.dayBlock, "Steve could not verify your Slack identity.");
  }
  const moved = new Date(`${picked}T${at}:00Z`).toISOString();
  try {
    const answer = await desk.actOnScheduled(actor, item.id, { action: "reschedule", version: item.version, at: moved },
      `calendar:move:${item.id}:${item.version}:${moved}:${event.user.id}`);
    waitUntil(sendToDm(slack, event.user.id, note(`🗓️ *${escapeSlack(answer.title)}* now goes out ${when(answer.at)}.`)));
  } catch (error) {
    return fail(CALENDAR_FORM.dayBlock, problemWords(error));
  }
  waitUntil(syncCalendars(slack.request));
  return { action: "close" };
}

