/**
 * Decision 90: `/steve connect`, one-step setup. The desk names the spaces a
 * person may connect (in its own word for them) and decides who may connect
 * them. Steve opens a picker; on submit he asks the desk to connect the chosen
 * spaces, then builds everything in one go: the rooms of those spaces and the
 * rooms with no space, their command centers, Steve's HQ and every room's
 * bookmarks. One message in the person's DM shows each piece as it lands.
 *
 * A person the desk doesn't know yet gets the desk's link step first (decision 84).
 * No model runs; the submit is the person's own approval.
 */
import type { SlackHandle, SlackViewContext, SlackViewResponse, SlackViewSubmitEvent } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { calendarSummary, syncCalendars } from "./calendar.ts";
import { drawRefusal, escapeSlack, toSlackMessage, type Drawn } from "./cards.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Room, Space } from "./desk-types.ts";
import { findHub, hubCommand } from "./hub.ts";
import { withLinkStep } from "./link-step.ts";
import { call, deskRooms, roomChannels, whoAmI } from "./room-slack.ts";
import { setUpRoom, type RoomResult } from "./rooms.ts";
import { sendToDm } from "./slack-post.ts";

type Request = SlackHandle["request"];

export const CONNECT_FORM = { callbackId: "steve.connect", blockId: "spaces", actionId: "picked" } as const;

const note = (mrkdwn: string): Drawn => ({ blocks: [{ type: "section", text: { type: "mrkdwn", text: mrkdwn } }], fallbackText: mrkdwn });
const plural = (word: string, count: number) => count === 1 ? word : `${word}s`;
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
const plain = (text: string, max: number) => ({ type: "plain_text", text: text.length > max ? `${text.slice(0, max - 1)}…` : text, emoji: true });

/** The picker: one checkbox per space, the connected ones ticked. */
export function drawConnectForm(word: string, spaces: Space[]) {
  const options = spaces.slice(0, 10).map(space => ({
    text: plain(space.label || space.id, 75), value: space.id,
    ...(space.detail?.trim() && { description: plain(space.detail.trim(), 75) }),
  }));
  const ticked = options.filter(option => spaces.find(space => space.id === option.value)?.connected);
  return {
    type: "modal",
    callback_id: CONNECT_FORM.callbackId,
    private_metadata: JSON.stringify({ w: word }),
    title: plain("Connect Steve", 24),
    submit: plain("Connect", 24),
    close: plain("Not yet", 24),
    blocks: [
      { type: "section", text: { type: "mrkdwn", text:
        `Pick the ${escapeSlack(plural(word, 2))} Steve brings to this workspace. He sets up their rooms, each room's command center and Steve's HQ in one go.` } },
      { type: "input", block_id: CONNECT_FORM.blockId, optional: true, label: plain(capital(plural(word, 2)), 2000),
        element: { type: "checkboxes", action_id: CONNECT_FORM.actionId, options, ...(ticked.length && { initial_options: ticked }) } },
      { type: "context", elements: [{ type: "mrkdwn", text: "The desk decides who may connect. Nothing is removed; connecting again only adds." }] },
    ],
  };
}

/** `/steve connect`: the link step, the picker, or (for a desk without spaces) the setup itself. */
export async function connectCommand(slack: Pick<SlackHandle, "request">, { actor, userId, triggerId }: { actor: string; userId: string; triggerId?: string }, now = new Date()): Promise<Drawn> {
  let list;
  try {
    list = await desk.listSpaces(actor);
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    if (problem?.code === "unknown_actor") {
      return withLinkStep(note(`*Step 1: link yourself to the desk.* ${escapeSlack(problem.message)}\nThen run \`/steve connect\` again.`), problem);
    }
    if (!(error instanceof DeskProblem && error.status === 404)) return drawRefusal("Steve could not reach the desk.");
    // A desk without spaces: every room the person manages.
    await runConnect(slack, { actor, userId, word: "space", spaces: null }, now);
    return note("Setting everything up. Steve shows each piece in your DM as it lands.");
  }
  if (!list.spaces.length) return note(`This desk has no ${escapeSlack(plural(list.word, 2))} to connect.`);
  if (!triggerId) return drawRefusal("Slack did not let Steve open the picker. Try `/steve connect` again.");
  const opened = await call(slack.request, "views.open", { trigger_id: triggerId, view: drawConnectForm(list.word, list.spaces) });
  if (!opened.ok) return drawRefusal("Slack did not open the picker. Try `/steve connect` again.");
  return note(`Pick the ${escapeSlack(plural(list.word, 2))} to connect in the form.`);
}

type StepState = "waiting" | "running" | "done" | "failed";
type Step = { label: string; state: StepState; detail?: string };
const MARKS: Record<StepState, string> = { waiting: "◻️", running: "⏳", done: "✅", failed: "⚠️" };

/** The one progress message. */
export function drawProgress(steps: Step[], finish?: { hub?: string }): Drawn {
  const lines = steps.map(step => `${MARKS[step.state]} ${step.label}${step.detail ? ` · ${step.detail}` : ""}`);
  const head = finish ? "*Steve is connected.*" : "*Connecting Steve…*";
  const tail = finish
    ? `🎩 Done.${finish.hub ? ` Start in Steve's HQ: <#${finish.hub}>.` : ""} St. Eve has blessed this workspace.`
    : "Each piece appears here as it lands.";
  return { blocks: [
    { type: "section", text: { type: "mrkdwn", text: `${head}\n${lines.join("\n")}` } },
    { type: "context", elements: [{ type: "mrkdwn", text: tail }] },
  ] as Drawn["blocks"], fallbackText: finish ? "Steve is connected." : "Connecting Steve…" };
}

type Connected = { actor: string; userId: string; word: string; spaces: Space[] | null };

/** Build everything for the connected spaces, updating one DM message as each piece lands. Never throws. */
export async function runConnect(slack: Pick<SlackHandle, "request">, { actor, userId, word, spaces }: Connected, now = new Date()) {
  const request: Request = slack.request;
  const chosen = spaces?.filter(space => space.connected) ?? null;
  const steps: Step[] = [
    { label: "Linked to the desk", state: "done" },
    { label: chosen ? `${chosen.length} ${escapeSlack(plural(word, chosen.length))} connected: ${chosen.map(space => escapeSlack(space.label)).join(", ")}` : "Every room on the desk", state: "done" },
    { label: "Rooms", state: "waiting" },
    { label: "Command centers", state: "waiting" },
    { label: "Steve's HQ and bookmarks", state: "waiting" },
    { label: "Shared calendars", state: "waiting" },
  ];
  const [, , rooms, centers, hq, calendars] = steps;
  const placed = await sendToDm(slack, userId, drawProgress(steps));
  const redraw = async (finish?: { hub?: string }) => {
    if (!placed?.ts) return;
    await call(request, "chat.update", { channel: placed.channel, ts: placed.ts, ...toSlackMessage(drawProgress(steps, finish)) }).catch(() => undefined);
  };
  let hub: string | undefined;
  try {
    rooms.state = "running";
    await redraw();
    const all = await deskRooms();
    if (all === null) throw new Error("desk");
    const ids = chosen ? new Set(chosen.map(space => space.id)) : null;
    const wanted = all.filter((room: Room) => room.managers.includes(actor) && (!room.space || !ids || ids.has(room.space)));
    const me = await whoAmI(request);
    const channels = await roomChannels(request);
    const results: RoomResult[] = [];
    for (const room of wanted) {
      results.push(await setUpRoom(request, room, channels, me, now)
        .catch((): RoomResult => ({ room, created: false, invited: 0, outcomes: [], problem: "failed" })));
    }
    const ready = results.filter(result => result.channel && !result.problem);
    rooms.state = results.length && ready.length === results.length ? "done" : results.length ? "failed" : "done";
    rooms.detail = ready.length ? ready.map(result => `<#${result.channel}>`).join(" ") : "none for these";
    await redraw();
    const canvases = results.flatMap(result => result.outcomes).filter(outcome => outcome === "canvas_created" || outcome === "canvas_updated").length;
    centers.state = canvases === ready.length ? "done" : "failed";
    centers.detail = `${canvases} canvas${canvases === 1 ? "" : "es"}, kept current`;
    hq.state = "running";
    await redraw();
    await hubCommand(request, actor, now);
    hub = await findHub(request);
    hq.state = hub ? "done" : "failed";
    if (hub) hq.detail = `<#${hub}>, the same bookmarks in every room`;
    // Decision 93: the desk's schedule as a shared list per space.
    calendars.state = "running";
    await redraw();
    Object.assign(calendars, calendarSummary(await syncCalendars(request)));
  } catch {
    for (const step of steps) if (step.state === "waiting" || step.state === "running") step.state = "failed";
  }
  await redraw({ hub });
  console.info("Connect", { steps: steps.map(step => step.state) });
  return steps;
}

/** The picker's submit: the desk decides, then Steve builds. */
export async function handleConnectView(event: SlackViewSubmitEvent, { slack, waitUntil }: SlackViewContext): Promise<SlackViewResponse | void> {
  let word = "space";
  try {
    word = String(JSON.parse(event.privateMetadata ?? "{}").w ?? word) || word;
  } catch {
    // Keep the plain word.
  }
  const view = (event.raw.view ?? {}) as { state?: { values?: Record<string, Record<string, { selected_options?: { value?: string }[] }>> } };
  const picked = (view.state?.values?.[CONNECT_FORM.blockId]?.[CONNECT_FORM.actionId]?.selected_options ?? [])
    .flatMap(option => typeof option.value === "string" ? [option.value] : []);
  const fail = (message: string): SlackViewResponse => ({ action: "errors", errors: { [CONNECT_FORM.blockId]: message.slice(0, 150) } });
  if (!picked.length) return fail(`Pick at least one ${word}.`);
  let actor: string;
  try {
    actor = actorFromSlack(event.teamId ?? slack.teamId ?? "", event.user.id);
  } catch {
    return fail("Steve could not verify your Slack identity.");
  }
  let list;
  try {
    list = await desk.connectSpaces(actor, picked, `connect:${event.viewId || "view"}:${event.user.id}:${picked.toSorted().join(",")}`);
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    return fail(problem && problem.code !== "invalid_request" || problem?.message ? problem!.message : "Steve could not reach the desk. Try again.");
  }
  // Only what was just picked is built now; spaces connected before keep their rooms.
  const spaces = list.spaces.map(space => ({ ...space, connected: picked.includes(space.id) }));
  waitUntil(runConnect(slack, { actor, userId: event.user.id, word: list.word, spaces }));
  return { action: "close" };
}
