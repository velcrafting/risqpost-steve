/**
 * What the person has open beside Steve's agent panel (decision 82).
 *
 * With Slack's agent messaging, a direct message to Steve carries the
 * conversation the person is viewing: a channel, or a message in it. Steve
 * turns that into guidance for the turn, so the model knows where a drafted
 * reply would go. The guidance holds only ids Steve checked, never message text.
 */

type Entity = { type?: unknown; value?: unknown };

const CHANNEL = /^[CG][A-Z0-9]+$/;
const TS = /^\d+\.\d+$/;

export type Viewed = { channel: string; threadTs?: string };

function entities(raw: Record<string, unknown>): Entity[] {
  for (const key of ["app_context", "context"]) {
    const holder = raw[key] as { entities?: unknown } | undefined;
    if (holder && Array.isArray(holder.entities)) return holder.entities as Entity[];
  }
  return [];
}

/** The channel (and thread) the person is viewing, from a DM's raw event, or undefined. */
export function viewedFrom(raw: unknown): Viewed | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  let channel: string | undefined;
  let threadTs: string | undefined;
  for (const { type, value } of entities(raw as Record<string, unknown>)) {
    if (type === "slack#/types/message_context" && value && typeof value === "object") {
      const { channel_id: id, message_ts: ts, thread_ts: root } = value as Record<string, unknown>;
      if (typeof id === "string" && CHANNEL.test(id)) {
        channel = id;
        const pick = typeof root === "string" && TS.test(root) ? root : typeof ts === "string" && TS.test(ts) ? ts : undefined;
        if (pick) threadTs = pick;
      }
    } else if (type === "slack#/types/channel_id" && typeof value === "string" && CHANNEL.test(value) && !channel) {
      channel = value;
    }
  }
  return channel ? { channel, ...(threadTs && { threadTs }) } : undefined;
}

/** Guidance for the turn: where the person is looking, and how drafting works there. */
export function viewedGuidance(viewed: Viewed | undefined): string | undefined {
  if (!viewed) return undefined;
  const where = viewed.threadTs
    ? `channel ${viewed.channel}, thread ${viewed.threadTs}`
    : `channel ${viewed.channel}`;
  return `The person has ${where} open beside this chat. If they ask you to draft or suggest a reply there, ` +
    `call read_conversation with channel "${viewed.channel}"` +
    (viewed.threadTs ? ` and thread_ts "${viewed.threadTs}"` : "") +
    ", then file the draft with the desk's proposeDraft. Nothing is sent until a person approves it on the desk.";
}
