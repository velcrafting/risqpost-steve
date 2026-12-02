import { callSlackApi } from "eve/channels/slack";
import { toSlackMessage, type Drawn } from "./cards.ts";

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
