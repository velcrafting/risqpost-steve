import { createHmac } from "node:crypto";

export function signSlackAction(signingSecret: string, {
  teamId = "TTEST",
  userId = "UREVIEW",
  channelId = "DTEST",
  messageTs = "1796220120.000001",
  threadTs,
  actionId,
  value,
  selectedOptionValue,
  label,
  triggerId,
  responseUrl,
}: {
  teamId?: string;
  userId?: string;
  channelId?: string;
  messageTs?: string;
  threadTs?: string;
  actionId: string;
  value?: string;
  selectedOptionValue?: string;
  /** The button's text, as Slack sends it. */
  label?: string;
  /** Slack's trigger for opening a form, valid for three seconds. */
  triggerId?: string;
  /** Where Steve answers the click privately. */
  responseUrl?: string;
}) {
  const payload = {
    type: "block_actions",
    ...(triggerId !== undefined && { trigger_id: triggerId }),
    ...(responseUrl !== undefined && { response_url: responseUrl }),
    team: { id: teamId },
    user: { id: userId },
    channel: { id: channelId },
    container: { type: "message", message_ts: messageTs, channel_id: channelId, is_ephemeral: false },
    message: { type: "message", ts: messageTs, thread_ts: threadTs },
    actions: [{
      type: selectedOptionValue === undefined ? "button" : "static_select",
      action_id: actionId,
      value,
      ...(label !== undefined && { text: { type: "plain_text", text: label } }),
      selected_option: selectedOptionValue === undefined ? undefined : { value: selectedOptionValue },
    }],
  };
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", signingSecret).update(`v0:${timestamp}:${body}`).digest("hex");
  return new Request("https://agent.invalid/eve/v1/slack", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-slack-request-timestamp": String(timestamp),
      "x-slack-signature": `v0=${digest}`,
    },
    body,
  });
}
