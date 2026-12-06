import { callSlackApi, type SlackHandle } from "eve/channels/slack";
import { toSlackMessage, type Drawn } from "./cards.ts";

async function request(slack: SlackHandle, operation: string, drawn: Drawn, target: Record<string, string> = {}) {
  try {
    const response = await slack.request(operation, {
      channel: slack.channelId, ...toSlackMessage(drawn), ...target,
    });
    if (response.ok) return true;
  } catch {
    // Log only the method. A transport error can include request details.
  }
  console.warn("Slack message delivery failed", { operation });
  return false;
}

/** Send a card to the handle's conversation; its message ts ("" if Slack gave none), or null when it failed. */
export async function showCard(slack: SlackHandle, card: Drawn): Promise<string | null> {
  try {
    const response = await slack.request("chat.postMessage", { channel: slack.channelId, ...toSlackMessage(card) });
    if (response.ok) return typeof response.ts === "string" ? response.ts : "";
  } catch {
    // Log only the method.
  }
  console.warn("Slack message delivery failed", { operation: "chat.postMessage" });
  return null;
}

export function updateMessage(slack: SlackHandle, messageTs: string, card: Drawn) {
  return request(slack, "chat.update", card, { ts: messageTs });
}

export function sendInThread(slack: SlackHandle, threadTs: string, message: Drawn) {
  return request(slack, "chat.postMessage", message, { thread_ts: threadTs });
}

export function sendPrivately(slack: SlackHandle, userId: string, message: Drawn) {
  return request(slack, "chat.postEphemeral", message, { user: userId });
}

export async function sendDirectMessage(userId: string, drawn: Drawn, slackFetch?: typeof fetch) {
  const options = { botToken: undefined, api: { fetch: slackFetch } };
  const opened = await callSlackApi({
    ...options,
    operation: "conversations.open",
    body: { users: userId },
  });
  const channel = opened.channel && typeof opened.channel === "object" && "id" in opened.channel
    ? opened.channel.id
    : undefined;
  if (!opened.ok || typeof channel !== "string" || !/^D[A-Za-z0-9]+$/.test(channel)) {
    throw new Error("Slack did not open a direct message.");
  }

  const result = await callSlackApi({
    ...options,
    operation: "chat.postMessage",
    body: { channel, ...toSlackMessage(drawn) },
  });
  if (!result.ok) throw new Error("Slack did not send the digest.");
}

/** A Slack conversation id for a direct message with the bot. */
export const isDirectMessage = (channelId: string | undefined) => /^D[A-Za-z0-9]+$/.test(channelId ?? "");

/** Send to a person's DM with Steve from inside a Slack handler. Where it landed, or null. */
export async function sendToDm(slack: Pick<SlackHandle, "request">, userId: string, drawn: Drawn): Promise<{ channel: string; ts: string } | null> {
  try {
    const opened = await slack.request("conversations.open", { users: userId });
    const channel = opened.channel && typeof opened.channel === "object" && "id" in opened.channel
      ? opened.channel.id : undefined;
    if (!opened.ok || typeof channel !== "string" || !isDirectMessage(channel)) return null;
    const sent = await slack.request("chat.postMessage", { channel, ...toSlackMessage(drawn) });
    return sent.ok === true ? { channel, ts: typeof sent.ts === "string" ? sent.ts : "" } : null;
  } catch {
    console.warn("Slack direct message failed");
    return null;
  }
}

/**
 * Answer through a command's or click's response URL. It works in any
 * conversation, also where Steve is not a member. Only Slack's hooks host.
 * Without `replace`, Slack is told plainly to leave the clicked message alone:
 * left out, a click on a shared message can replace it for everyone.
 */
export async function respondVia(responseUrl: string | undefined, drawn: Drawn, { inChannel = false, replace = false } = {}) {
  if (!responseUrl || !/^https:\/\/hooks\.slack\.com\//.test(responseUrl)) return false;
  try {
    const response = await fetch(responseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        response_type: inChannel ? "in_channel" : "ephemeral", replace_original: replace, ...toSlackMessage(drawn),
      }),
    });
    if (response.ok) return true;
  } catch {
    // The URL is a credential of sorts; never log it.
  }
  console.warn("Slack response URL delivery failed");
  return false;
}
