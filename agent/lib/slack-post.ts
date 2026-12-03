import type { SlackHandle } from "eve/channels/slack";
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

export function sendCard(slack: SlackHandle, card: Drawn) {
  return request(slack, "chat.postMessage", card);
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
