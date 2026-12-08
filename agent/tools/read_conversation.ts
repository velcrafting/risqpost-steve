/**
 * Read the chat thread a person has open, so Steve can draft a reply there (decision 82).
 *
 * Steve reads only for the person in this turn, and only a conversation that
 * person belongs to: the tool checks membership before it reads. It reads
 * private channels Steve was invited to (`groups:history`). It returns at most
 * 50 messages, oldest first, and nothing is filed or sent here. Drafting goes
 * through the desk's `proposeDraft`, which a person approves.
 */
import { callSlackApi } from "eve/channels/slack";
import { defineTool } from "eve/tools";
import { z } from "zod";
import { actorFromPrincipal } from "../lib/actor.ts";
import { botTokenFor } from "../lib/workspaces.ts";

const LIMIT = 50;
const PAGES = 10;
const KEPT = new Set(["thread_broadcast", "bot_message"]);

const PLAIN: Record<string, string> = {
  // Seen live: the app was installed without `groups:history`. Inviting Steve can't fix that, so say what can.
  missing_scope: "Steve's Slack app doesn't have permission to read private channels yet (the groups:history scope). " +
    "Inviting Steve won't fix it: a workspace admin needs to reinstall the app. Until then, ask the person to paste the message.",
  not_in_channel: "Steve isn't in that channel. Ask the person to invite Steve to it first.",
  channel_not_found: "Steve can't see that channel. Ask the person to invite Steve to it first.",
  thread_not_found: "That thread isn't there any more.",
};

function plain(error: unknown) {
  return PLAIN[String(error)] ?? "Slack didn't let Steve read that conversation.";
}

type Slack = (operation: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;

async function isMember(slack: Slack, channel: string, userId: string) {
  let cursor: string | undefined;
  for (let page = 0; page < PAGES; page += 1) {
    const result = await slack("conversations.members", { channel, limit: 1000, ...(cursor && { cursor }) });
    if (!result.ok) return { ok: false as const, error: result.error };
    if ((result.members as unknown[] | undefined)?.includes(userId)) return { ok: true as const, member: true };
    cursor = (result.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined;
    if (!cursor) break;
  }
  return { ok: true as const, member: false };
}

function at(ts: unknown) {
  const seconds = Number(ts);
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null;
}

/**
 * Decision 98: the name Slack attaches to a person's message, so the desk's card
 * says who wrote it (seen live: a raw member id). Slack sends `user_profile` with
 * most messages; with none, the member id stands. No extra scope is needed.
 */
function authorOf(message: Record<string, unknown>): string | null {
  // A message an integration sent under a name (a support inbox forwarding a customer) carries `username`.
  if (message.subtype === "bot_message" && typeof message.username === "string" && message.username.trim()) return message.username.trim();
  const profile = message.user_profile as { display_name?: unknown; real_name?: unknown } | undefined;
  for (const name of [profile?.display_name, profile?.real_name]) if (typeof name === "string" && name.trim()) return name.trim();
  return typeof message.user === "string" ? message.user : null;
}

export default defineTool({
  description:
    "Read the Slack conversation the person has open (a private channel, or one thread in it) so you can draft a reply. " +
    "Use the channel and thread the turn's guidance names. Returns up to 50 messages, oldest first. Sends nothing.",
  inputSchema: z.object({
    channel: z.string().regex(/^[CG][A-Z0-9]+$/).describe("The channel id from the guidance."),
    thread_ts: z.string().regex(/^\d+\.\d+$/).optional().describe("The thread's root message ts from the guidance, if a thread is open."),
  }),
  async execute({ channel, thread_ts: threadTs }, ctx) {
    const actor = actorFromPrincipal(ctx.session.auth.current?.principalId);
    if (!actor) throw new Error("Steve reads a conversation only for a person he can identify.");
    const [, teamId, userId] = actor.split(":");
    const slack: Slack = async (operation, body) =>
      await callSlackApi({ botToken: botTokenFor, context: { teamId }, operation, body }) as Record<string, unknown>;

    const membership = await isMember(slack, channel, userId);
    if (!membership.ok) return { read: false, reason: plain(membership.error) };
    if (!membership.member) return { read: false, reason: "The person isn't in that conversation, so Steve won't read it for them." };

    const result = threadTs
      ? await slack("conversations.replies", { channel, ts: threadTs, limit: LIMIT })
      : await slack("conversations.history", { channel, limit: LIMIT });
    if (!result.ok) return { read: false, reason: plain(result.error) };
    const raw = (result.messages as Record<string, unknown>[] | undefined) ?? [];
    // `history` comes newest first; `replies` oldest first.
    const ordered = threadTs ? raw : [...raw].reverse();
    const messages = ordered.slice(-LIMIT)
      // Only what was written: no joins, topic changes or other system lines. Messages an integration
      // sends under a name (`bot_message`, seen live: a support inbox) count, since a customer's words often arrive that way.
      .filter(message => typeof message.text === "string" && message.text && (!message.subtype || KEPT.has(String(message.subtype))))
      .map(message => ({
        author: authorOf(message),
        text: String(message.text),
        at: at(message.ts),
      }));
    const root = threadTs ?? (typeof ordered.at(-1)?.ts === "string" ? String(ordered.at(-1)!.ts) : undefined);
    return { read: true, reply_to: root ? { channel, thread_ts: root } : null, messages };
  },
});
