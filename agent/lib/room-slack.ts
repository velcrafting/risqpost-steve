/**
 * Slack and desk helpers shared by rooms (decision 80) and the features built on
 * them: command centers, war rooms, the brief and the hub (decisions 85 to 88).
 */
import type { SlackHandle } from "eve/channels/slack";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Card, Room } from "./desk-types.ts";

type Request = SlackHandle["request"];
export type Me = { userId: string; teamId: string };

export async function call(request: Request, method: string, body: Record<string, unknown>) {
  const response = await request(method, body);
  return response as { ok: boolean; error?: string; [field: string]: unknown };
}

/** Steve's own Slack identity: his user, to leave out of member lists, and the workspace. */
export async function whoAmI(request: Request) {
  const me = await call(request, "auth.test", {});
  if (!me.ok || typeof me.user_id !== "string" || typeof me.team_id !== "string") throw new Error("Slack did not say who Steve is.");
  return { userId: me.user_id, teamId: me.team_id };
}

/** Steve's private channels by name. Slack lists only the private channels Steve is in. */
export async function roomChannels(request: Request) {
  const channels = new Map<string, string>();
  let cursor = "";
  do {
    const page = await call(request, "conversations.list", {
      types: "private_channel", exclude_archived: true, limit: 200, ...(cursor && { cursor }),
    });
    if (!page.ok) throw new Error(`Slack did not list channels: ${page.error ?? "unknown"}`);
    for (const channel of (page.channels as { id: string; name: string }[] | undefined) ?? []) channels.set(channel.name, channel.id);
    cursor = (page.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "";
  } while (cursor);
  return channels;
}

export async function channelMembers(request: Request, channel: string) {
  const members: string[] = [];
  let cursor = "";
  do {
    const page = await call(request, "conversations.members", { channel, limit: 200, ...(cursor && { cursor }) });
    if (!page.ok) throw new Error(`Slack did not list members: ${page.error ?? "unknown"}`);
    members.push(...((page.members as string[] | undefined) ?? []));
    cursor = (page.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "";
  } while (cursor);
  return members;
}

/** A Slack user id from one of the desk's actors, if it is in this workspace. */
export function userIn(teamId: string, actor: string) {
  const [platform, team, user] = actor.split(":");
  return platform === "slack" && team === teamId && user ? user : undefined;
}

export async function cardAs(actor: string, cardId: string): Promise<Card | null> {
  try {
    return await desk.getCard(actor, cardId);
  } catch (error) {
    if (error instanceof DeskProblem && (error.problem.code === "not_found" || error.problem.code === "unknown_actor")) return null;
    throw error;
  }
}

export async function deskRooms(): Promise<Room[] | null> {
  try {
    return (await desk.listRooms()).rooms ?? [];
  } catch (error) {
    if (error instanceof DeskProblem && error.status === 404) return [];
    return null;
  }
}

