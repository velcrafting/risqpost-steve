/**
 * Map P13: a link to a card in its source system unfurls in Slack.
 * In the sharer's own DM with Steve, the preview shows the card. Anywhere
 * else it says only that a decision is on the desk: the card stays in DMs
 * (channel-first rule), and Open sends it to each clicker's own DM, where the
 * desk decides what that person may see.
 */
import type { SlackInboundEventContext } from "eve/channels/slack";
import { actorFromSlack } from "./actor.ts";
import { CARD_ACTIONS, encodeCardRef } from "./card-actions.ts";
import { escapeSlack, localTime } from "./cards.ts";
import { desk, DeskProblem } from "./desk-client.ts";
import type { Card } from "./desk-types.ts";
import { isDirectMessage } from "./slack-post.ts";
import { cardEntity, workObjectsOn } from "./work-objects.ts";

/** Open on an unfurl: the message is the sharer's, so there is no digest to tick. */
export const UNFURL_OPEN = `${CARD_ACTIONS.open}.link`;

const plain = (text: string) => ({ type: "plain_text", text, emoji: true });
const openButton = (card: Card) => ({
  type: "actions",
  elements: [{ type: "button", action_id: UNFURL_OPEN, text: plain("Open"), value: encodeCardRef({ cardId: card.id, version: card.version }) }],
});

function quote(text: string): string {
  const short = text.length > 280 ? `${text.slice(0, 279)}…` : text;
  return short.split("\n").map(line => `>${escapeSlack(line)}`).join("\n");
}

/** The preview in the sharer's own DM with Steve. */
export function drawFullUnfurl(card: Card) {
  const facts = [
    card.priority === "urgent" ? "🔴 Urgent" : undefined,
    card.due_at ? `Due ${localTime(card.due_at)}` : undefined,
    card.group.trim() ? escapeSlack(card.group) : undefined,
    ...(card.details ?? []).slice(0, 4).map(({ name, value }) => `${escapeSlack(name)}: ${escapeSlack(value)}`),
  ].filter(Boolean);
  return {
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*${escapeSlack(card.title.trim() || "Decision")}*\n${quote(card.item.text)}` } },
      ...(facts.length ? [{ type: "context", elements: [{ type: "mrkdwn", text: facts.join(" · ") }] }] : []),
      openButton(card),
    ],
  };
}

/** The preview anywhere else: no card details. */
export function drawPlainUnfurl(card: Card) {
  return {
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: "*A decision on the desk.* Open it to see it in your DM with Steve, if it's yours to see." } },
      openButton(card),
    ],
  };
}

type LinkShared = {
  type: "link_shared";
  user?: string;
  channel?: string;
  message_ts?: string;
  unfurl_id?: string;
  source?: string;
  links?: { url?: string }[];
};

async function ownDm(ctx: SlackInboundEventContext, userId: string): Promise<string | undefined> {
  const opened = await ctx.slack.request("conversations.open", { users: userId }).catch(() => ({ ok: false }));
  const channel = "channel" in opened && opened.channel && typeof opened.channel === "object" && "id" in opened.channel
    ? opened.channel.id : undefined;
  return typeof channel === "string" ? channel : undefined;
}

/** `link_shared`: unfurl each card link the sharer can see. Other links are left alone. */
export async function handleLinkShared(ctx: SlackInboundEventContext): Promise<boolean> {
  const event = ctx.envelope.event as unknown as LinkShared;
  if (event.type !== "link_shared") return false;
  console.info("Link shared", { source: event.source ?? "unknown", channel: event.channel?.[0] ?? "-", links: event.links?.length ?? 0 });
  if (typeof event.user !== "string" || !event.links?.length) return true;
  let actor: string;
  try {
    actor = actorFromSlack(ctx.envelope.team_id, event.user);
  } catch {
    return true;
  }
  const inOwnDm = isDirectMessage(event.channel) && event.channel === await ownDm(ctx, event.user);
  const unfurls: Record<string, unknown> = {};
  const entities: Record<string, unknown>[] = [];
  for (const { url } of event.links.slice(0, 5)) {
    if (typeof url !== "string") continue;
    try {
      const { card_id } = await desk.resolveLink(actor, url);
      const card = await desk.getCard(actor, card_id);
      unfurls[url] = inOwnDm ? drawFullUnfurl(card) : drawPlainUnfurl(card);
      // Decision 94: the same card as a Work Object, as full as the preview may be.
      if (workObjectsOn()) entities.push(cardEntity(card, url, { full: inOwnDm }));
    } catch (error) {
      // Not a card, or not one this person can see: no preview. The code only, never the link or the card.
      console.info("Unfurl skipped", { code: error instanceof DeskProblem ? error.problem.code : "unreachable" });
    }
  }
  if (!Object.keys(unfurls).length) {
    console.info("Unfurl", { unfurled: 0 });
    return true;
  }
  const target = event.unfurl_id && event.source
    ? { unfurl_id: event.unfurl_id, source: event.source }
    : { channel: event.channel, ts: event.message_ts };
  const unfurl = (extra: Record<string, unknown>) => ctx.slack.request("chat.unfurl", { ...target, unfurls, ...extra })
    .catch(() => ({ ok: false, error: "unreachable" })) as Promise<{ ok?: boolean; error?: string }>;
  let sent = await unfurl(entities.length ? { metadata: { entities } } : {});
  // Decision 99: a Work Object Slack refuses never costs the card its plain preview.
  const refused = entities.length && sent.ok !== true ? sent.error ?? "unknown" : undefined;
  if (refused) sent = await unfurl({});
  console.info("Unfurl", { unfurled: Object.keys(unfurls).length, sent: sent.ok === true, inOwnDm, workObjects: entities.length,
    ...(refused && { workObjectRefused: refused }), ...(sent.ok !== true && { error: sent.error ?? "unknown" }) });
  return true;
}
