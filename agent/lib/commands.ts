/**
 * `/steve`: what's waiting for you, shown only to you, and `/steve time`, which
 * shows a typed time in every reader's own time zone. No model runs. Replies go
 * through the command's response URL, so they work in any conversation, also
 * where Steve is not a member.
 */
import type { SlackSlashCommand, SlackSlashCommandContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { drawDigest, escapeSlack, localTime, utcTime, type Drawn } from "./cards.ts";
import { withLinkStep } from "./link-step.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { CardSummary } from "./desk-types.ts";
import { createDecisionLog, LOG_DAYS } from "./decision-log.ts";
import { dmLink } from "./home.ts";
import { describeRooms } from "./rooms.ts";
import { warRoomCommand } from "./warroom.ts";
import { hubCommand } from "./hub.ts";
import { buildBrief, drawBriefMessage } from "./brief.ts";
import { respondVia } from "./slack-post.ts";
import { calendarCommand } from "./calendar.ts";
import { connectCommand } from "./connect.ts";

export const COMMAND = "/steve";

function note(mrkdwn: string, fallbackText = mrkdwn): Drawn {
  return { blocks: [{ type: "section", text: { type: "mrkdwn", text: mrkdwn } }], fallbackText };
}

export const helpText = [
  "*/steve* shows what's waiting for you. Only you see it.",
  "*/steve time 15:00 UTC* shows a time to everyone here in their own time zone.",
  `*/steve log* makes you a canvas of the last ${LOG_DAYS} days of decisions you can see. Only you can open it.`,
  "*/steve connect* connects this workspace to the desk in one step: pick what to bring in, and Steve builds the rooms, their command centers and his HQ.",
  "*/steve calendar* sends you what the desk has scheduled for the next 7 days, with Approve and Reschedule.",
  "*/steve rooms* lists the desk's rooms. A room manager can set them up from there.",
  "*/steve brief* makes you a brief of today's decisions you can see; *week* for the last 7 days. Only you can open it.",
  "*/steve hub* makes Steve's HQ, a lobby with a directory of the desk's rooms. A room manager can make it.",
  "*/steve warroom [group]* opens a war room for a group in a crisis. Only a manager the desk names can open one.",
  "*/steve bookmark* adds a bookmark to this conversation that opens Steve, where each person sees their own queue.",
  "Add a day if it isn't today (`tomorrow` or `2026-12-04`) and always a zone (`UTC`, `+01:00` or `Europe/Paris`). "
    + "Steve can't see your time zone, so he needs it from you.",
].join("\n");

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Minutes east of UTC for a zone at an instant, or undefined for an unknown zone. */
function zoneOffset(zone: string): ((at: number) => number) | undefined {
  const lower = zone.toLowerCase();
  if (lower === "utc" || lower === "gmt" || lower === "z") return () => 0;
  const fixed = /^(?:utc|gmt)?([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(lower);
  if (fixed) {
    const minutes = Number(fixed[2]) * 60 + Number(fixed[3] ?? 0);
    if (Number(fixed[2]) > 14 || Number(fixed[3] ?? 0) > 59 || minutes > 14 * 60) return undefined;
    return () => (fixed[1] === "-" ? -minutes : minutes);
  }
  if (!zone.includes("/")) return undefined;
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
  } catch {
    return undefined;
  }
  return at => {
    const name = format.formatToParts(at).find(part => part.type === "timeZoneName")?.value ?? "GMT";
    const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
    return match ? (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) : 0;
  };
}

export type TypedTime = { at: Date } | { problem: string };

/**
 * Read "[today|tomorrow|YYYY-MM-DD] H[:MM][am|pm] ZONE". Without a day, the time
 * is today in that zone, even if it has passed.
 */
export function parseTypedTime(text: string, now: Date): TypedTime {
  const words = text.trim().replace(/\s+(am|pm)\b/gi, "$1").split(/\s+/).filter(Boolean);
  if (!words.length) return { problem: "Type a time and a zone, for example `/steve time 15:00 UTC`." };

  let day: "today" | "tomorrow" | [number, number, number] = "today";
  let clock: [number, number] | undefined;
  let offsetAt: ((at: number) => number) | undefined;
  for (const word of words) {
    const lower = word.toLowerCase();
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(lower);
    const time = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(lower);
    if (lower === "today" || lower === "tomorrow") day = lower;
    else if (date) day = [Number(date[1]), Number(date[2]), Number(date[3])];
    else if (time && !clock && (time[2] !== undefined || time[3] !== undefined)) {
      let hour = Number(time[1]);
      const minute = Number(time[2] ?? 0);
      if (time[3]) {
        if (hour < 1 || hour > 12) return { problem: `"${escapeSlack(word)}" isn't a time on a 12-hour clock.` };
        hour = (hour % 12) + (time[3] === "pm" ? 12 : 0);
      }
      if (hour > 23 || minute > 59) return { problem: `"${escapeSlack(word)}" isn't a time of day.` };
      clock = [hour, minute];
    } else if (!offsetAt && (offsetAt = zoneOffset(word))) continue;
    else return { problem: `Steve doesn't understand "${escapeSlack(word)}".` };
  }
  if (!clock) return { problem: "Add a time, for example `15:00` or `3pm`." };
  if (!offsetAt) {
    return { problem: "Add a zone, for example `15:00 UTC`, `15:00 +01:00` or `15:00 Europe/Paris`. Steve can't see your time zone." };
  }

  let ymd: [number, number, number];
  if (Array.isArray(day)) {
    ymd = day;
    const check = new Date(Date.UTC(ymd[0], ymd[1] - 1, ymd[2]));
    if (check.getUTCMonth() !== ymd[1] - 1 || check.getUTCDate() !== ymd[2]) return { problem: "That date doesn't exist." };
  } else {
    const there = new Date(now.getTime() + offsetAt(now.getTime()) * MINUTE + (day === "tomorrow" ? DAY : 0));
    ymd = [there.getUTCFullYear(), there.getUTCMonth() + 1, there.getUTCDate()];
  }
  const wall = Date.UTC(ymd[0], ymd[1] - 1, ymd[2], clock[0], clock[1]);
  // The zone's offset at the wall time, refined once for a zone with daylight saving.
  const guess = wall - offsetAt(wall) * MINUTE;
  return { at: new Date(wall - offsetAt(guess) * MINUTE) };
}

/** What the conversation sees for `/steve time`: the time as a local-time token, and who shared it. */
export function drawSharedTime(userId: string, at: Date): Drawn {
  const iso = at.toISOString();
  return note(`🕒 Time from <@${userId}>: ${localTime(iso)}.`, `Time: ${utcTime(iso)}`);
}

async function waitingFor(command: SlackSlashCommand, teamId: string, now: Date): Promise<Drawn> {
  let actor: string;
  try {
    actor = actorFromSlack(teamId, command.user.id);
  } catch {
    return note("Steve could not verify your Slack identity.");
  }
  let cards: CardSummary[];
  try {
    ({ cards } = await desk.listWaiting(actor));
  } catch (error) {
    const problem = error instanceof DeskProblem ? error.problem : undefined;
    const known = problem?.code === "unknown_actor" || problem?.code === "refused";
    return withLinkStep(note(known ? escapeSlack(problem.message) : "Steve could not reach the desk."), problem);
  }
  if (!cards.length) return note("*Nothing is waiting for you.*\nEven St. Eve takes the afternoon off.", "Nothing is waiting for you.");
  const urgent = cards.filter(card => card.priority === "urgent").length;
  return drawDigest({ actor, waiting: cards.length, urgent }, cards, now);
}

/** Decision 78: the easter egg. Ask Steve for "the other Steve". */
export const NOT_THAT_STEVE = [
  "Not that Steve. I'm St. Eve, patron saint of cross-functional work. I bring you the decision; you make it.",
  "You're thinking of another Steve. This one has never given a keynote. He files your approvals, with a receipt.",
  "Wrong Steve. The others get standing ovations. I get a queue, and I've never missed a deadline in it.",
  "There are a lot of Steves. Only one reads the rules before he speaks, and he's typing this.",
  "The other Steve is in a meeting. I'm the one who made that meeting unnecessary.",
] as const;

export const notThatSteve = (pick = Math.random()) =>
  note(`🎩 ${NOT_THAT_STEVE[Math.floor(pick * NOT_THAT_STEVE.length) % NOT_THAT_STEVE.length]}`);

export async function handleSlashCommand(command: SlackSlashCommand, ctx: SlackSlashCommandContext, now = new Date()) {
  if (command.command !== COMMAND || !command.user?.id) return;
  const [first = "", ...rest] = command.text.trim().split(/\s+/);
  const verb = first.toLowerCase();
  const privately = (drawn: Drawn) => respondVia(command.responseUrl, drawn);

  if (verb === "" || verb === "waiting") {
    const drawn = await waitingFor(command, command.teamId ?? ctx.slack.teamId ?? "", now);
    const sent = await privately(drawn);
    console.info("Slash command", { verb: "waiting", sent });
    return;
  }
  if (verb === "time") {
    const typed = parseTypedTime(rest.join(" "), now);
    if ("problem" in typed) {
      await privately(note(`${typed.problem}\n${helpText}`));
      return;
    }
    const sent = await respondVia(command.responseUrl, drawSharedTime(command.user.id, typed.at), { inChannel: true });
    console.info("Slash command", { verb: "time", sent });
    return;
  }
  if (verb === "steve" || verb === "who") {
    const sent = await respondVia(command.responseUrl, notThatSteve(), { inChannel: true });
    console.info("Slash command", { verb: "steve", sent });
    return;
  }
  if (verb === "rooms") {
    // Decision 80: the desk's rooms, privately; a manager gets Set up rooms.
    let drawn: Drawn;
    try {
      drawn = await describeRooms(ctx.slack.request, actorFromSlack(command.teamId ?? ctx.slack.teamId ?? "", command.user.id));
    } catch {
      drawn = note("Steve could not verify your Slack identity.");
    }
    const sent = await privately(drawn);
    console.info("Slash command", { verb: "rooms", sent });
    return;
  }
  if (verb === "brief") {
    // Decision 87: the executive brief, on request, for the person who asked.
    const teamId = command.teamId ?? ctx.slack.teamId ?? "";
    let drawn: Drawn;
    try {
      const outcome = await buildBrief(ctx.slack, {
        actor: actorFromSlack(teamId, command.user.id), userId: command.user.id, teamId,
        period: rest[0]?.toLowerCase() === "week" ? "week" : "day",
      }, { now });
      drawn = outcome.kind === "created" ? drawBriefMessage(outcome) : withLinkStep(note(escapeSlack(outcome.message)), outcome.problem);
    } catch {
      drawn = note("Steve could not make the brief. Try again.");
    }
    const sent = await privately(drawn);
    console.info("Slash command", { verb: "brief", sent });
    return;
  }
  if (verb === "connect") {
    // Decision 90: one-step setup.
    let drawn: Drawn;
    try {
      drawn = await connectCommand(ctx.slack, {
        actor: actorFromSlack(command.teamId ?? ctx.slack.teamId ?? "", command.user.id), userId: command.user.id, triggerId: command.triggerId,
      }, now);
    } catch {
      drawn = note("Steve could not verify your Slack identity.");
    }
    const sent = await privately(drawn);
    console.info("Slash command", { verb: "connect", sent });
    return;
  }
  if (verb === "calendar") {
    // Decision 93: the schedule in the person's DM, with its buttons.
    const sent = await privately(await calendarCommand(ctx.slack, { userId: command.user.id }, now));
    console.info("Slash command", { verb: "calendar", sent });
    return;
  }
  if (verb === "hub") {
    // Decision 88: Steve's HQ, for a room manager.
    let drawn: Drawn;
    try {
      drawn = await hubCommand(ctx.slack.request, actorFromSlack(command.teamId ?? ctx.slack.teamId ?? "", command.user.id), now);
    } catch {
      drawn = note("Steve could not set up the HQ. Try again.");
    }
    const sent = await privately(drawn);
    console.info("Slash command", { verb: "hub", sent });
    return;
  }
  if (verb === "warroom") {
    // Decision 86: a manager the desk names opens a war room.
    let drawn: Drawn;
    try {
      drawn = await warRoomCommand(ctx.slack.request, actorFromSlack(command.teamId ?? ctx.slack.teamId ?? "", command.user.id), rest.join(" "), now);
    } catch {
      drawn = note("Steve could not open the war room. Try again.");
    }
    const sent = await privately(drawn);
    console.info("Slash command", { verb: "warroom", sent });
    return;
  }
  if (verb === "bookmark") {
    const outcome = await addBookmark(command, ctx);
    console.info("Slash command", { verb: "bookmark", outcome });
    await privately(note(bookmarkReplies[outcome]));
    return;
  }
  if (verb === "log") {
    const outcome = await decisionLog(command, ctx, now);
    console.info("Slash command", { verb: "log", outcome: outcome.kind });
    await privately(withLinkStep(note(
      outcome.kind === "created" ? `Your decision log is ready: <${outcome.url}|open the canvas>. Only you can open it.`
        : outcome.kind === "empty" ? `Nothing was decided in the last ${LOG_DAYS} days that you can see.`
        : escapeSlack(outcome.message),
    ), outcome.kind === "problem" && "problem" in outcome ? outcome.problem : undefined));
    return;
  }
  await privately(note(helpText));
}

async function decisionLog(command: SlackSlashCommand, { slack }: SlackSlashCommandContext, now: Date) {
  const teamId = command.teamId ?? slack.teamId;
  let actor: string;
  try {
    actor = actorFromSlack(teamId ?? "", command.user.id);
  } catch {
    return { kind: "problem", message: "Steve could not verify your Slack identity." } as const;
  }
  return createDecisionLog(slack, { actor, userId: command.user.id, teamId }, now);
}

export const BOOKMARK_TITLE = "What's waiting for me · Steve";

const bookmarkReplies = {
  added: "Added a bookmark to this conversation. It opens Steve, and each person sees only their own queue there.",
  not_in_channel: "Invite Steve to this conversation first, then try again.",
  no_link: "Steve can't build the bookmark link: `SLACK_APP_ID` isn't set.",
  failed: "Steve could not add the bookmark.",
} as const;

/**
 * Map P11: a bookmark in the conversation that opens Steve's app page, where
 * each person sees their own queue. The link carries no card and no person.
 * Steve can't read bookmarks (`bookmarks:read` is not granted), so asking twice
 * adds a second one; anyone in the conversation can remove it.
 */
async function addBookmark(command: SlackSlashCommand, { slack }: SlackSlashCommandContext): Promise<keyof typeof bookmarkReplies> {
  const link = dmLink(command.teamId ?? slack.teamId, process.env.SLACK_APP_ID, undefined);
  if (!link) return "no_link";
  try {
    const added = await slack.request("bookmarks.add", {
      channel_id: command.channelId, title: BOOKMARK_TITLE, type: "link", link, emoji: ":inbox_tray:",
    });
    if (added.ok) return "added";
    return added.error === "not_in_channel" || added.error === "channel_not_found" ? "not_in_channel" : "failed";
  } catch {
    return "failed";
  }
}
