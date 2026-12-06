/**
 * A small fake Slack that remembers channels, members, channel canvases,
 * topics and bookmarks, for the room features (decisions 80 and 85 to 88).
 */
export type WorldChannel = {
  id: string; name: string; isPrivate: boolean; created: number; archived: boolean;
  purpose: string; topic: string; canvas?: string;
  /** Canvas tabs, as Slack now keeps them: several per channel. */
  tabs?: { label: string; file_id: string }[];
};

/** Slack form fields carry objects as JSON text. */
const json = <T>(value: unknown): T => (typeof value === "string" ? JSON.parse(value) : value) as T;

export function slackWorld({ created = 1796220000 } = {}) {
  const channels = new Map<string, WorldChannel>();
  const members = new Map<string, Set<string>>();
  const canvases = new Map<string, { channel?: string; markdown: string; access: Record<string, string> }>();
  const bookmarks = new Map<string, { id: string; title: string; link: string }[]>();
  const names = new Map<string, string>();
  let ts = 0;
  let next = 0;
  const byName = (name: string) => [...channels.values()].find(channel => channel.name === name);
  const reply = (method: string, body: Record<string, unknown>): Record<string, unknown> => {
    const channelId = String(body.channel ?? body.channel_id ?? "");
    switch (method) {
      case "auth.test": return { ok: true, user_id: "USTEVE", team_id: "TTEST" };
      case "conversations.list": {
        const types = String(body.types ?? "");
        const list = [...channels.values()].filter(channel =>
          (!channel.archived || String(body.exclude_archived) === "false")
          && (types.includes("private_channel") && channel.isPrivate || types.includes("public_channel") && !channel.isPrivate));
        return { ok: true, channels: list.map(({ id, name, archived }) => ({ id, name, is_archived: archived })), response_metadata: { next_cursor: "" } };
      }
      case "conversations.create": {
        const name = String(body.name);
        if (byName(name)) return { ok: false, error: "name_taken" };
        const id = `${String(body.is_private) === "true" ? "G" : "C"}${++next}`;
        channels.set(id, { id, name, isPrivate: String(body.is_private) === "true", created, archived: false, purpose: "", topic: "" });
        names.set(name, id);
        members.set(id, new Set(["USTEVE"]));
        return { ok: true, channel: { id, name } };
      }
      case "conversations.info": {
        const channel = channels.get(channelId);
        if (!channel) return { ok: false, error: "channel_not_found" };
        return { ok: true, channel: {
          id: channel.id, name: channel.name, created: channel.created, is_archived: channel.archived,
          num_members: members.get(channel.id)?.size ?? 0,
          topic: { value: channel.topic }, purpose: { value: channel.purpose },
          // Like Slack today: canvases as tabs, and no properties.canvas.
          properties: { tabs: (channel.tabs ?? []).map(({ label, file_id }) => ({ type: "canvas", label, data: { file_id } })) },
        } };
      }
      case "conversations.setPurpose": channels.get(channelId)!.purpose = String(body.purpose); return { ok: true };
      case "conversations.setTopic": channels.get(channelId)!.topic = String(body.topic); return { ok: true };
      case "conversations.archive": channels.get(channelId)!.archived = true; return { ok: true };
      case "conversations.members": return { ok: true, members: [...members.get(channelId) ?? []] };
      case "conversations.invite":
        for (const user of String(body.users).split(",")) members.get(channelId)?.add(user);
        return { ok: true };
      case "conversations.open": return { ok: true, channel: { id: "D" + body.users } };
      case "conversations.canvases.create": {
        const channel = channels.get(channelId)!;
        const id = `F${++next}`;
        channel.canvas ??= id;
        (channel.tabs ??= []).push({ label: String(body.title ?? ""), file_id: id });
        canvases.set(id, { channel: channelId, markdown: json<{ markdown: string }>(body.document_content).markdown, access: {} });
        return { ok: true, canvas_id: id };
      }
      case "canvases.create": {
        const id = `F${++next}`;
        canvases.set(id, { markdown: json<{ markdown: string }>(body.document_content).markdown, access: {} });
        return { ok: true, canvas_id: id };
      }
      case "canvases.edit": {
        const canvas = canvases.get(String(body.canvas_id));
        if (!canvas) return { ok: false, error: "canvas_not_found" };
        const [change] = json<{ operation: string; document_content: { markdown: string } }[]>(body.changes);
        if (change.operation === "replace") canvas.markdown = change.document_content.markdown;
        return { ok: true };
      }
      case "canvases.access.set": {
        const canvas = canvases.get(String(body.canvas_id))!;
        for (const user of json<string[]>(body.user_ids)) canvas.access[user] = String(body.access_level);
        return { ok: true };
      }
      case "chat.getPermalink": return { ok: true, permalink: `https://slack.invalid/archives/${channelId}/p${String(body.message_ts).replace(".", "")}` };
      case "bookmarks.list": return { ok: true, bookmarks: bookmarks.get(channelId) ?? [] };
      case "bookmarks.add": {
        const list = bookmarks.get(channelId) ?? [];
        list.push({ id: `Bk${++next}`, title: String(body.title), link: String(body.link) });
        bookmarks.set(channelId, list);
        return { ok: true };
      }
      case "bookmarks.edit": {
        const found = bookmarks.get(channelId)?.find(bookmark => bookmark.id === body.bookmark_id);
        if (found) found.link = String(body.link);
        return { ok: true };
      }
      default: return { ok: true, ts: `1796300000.${String(++ts).padStart(6, "0")}`, channel: channelId };
    }
  };
  return { channels, members, canvases, bookmarks, names, reply, byName };
}
