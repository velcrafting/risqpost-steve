/**
 * "Helpful / not helpful" under Steve's written replies. Steve keeps no state,
 * so a click is logged as a count-free event and thanked privately.
 */
import { defineSlackRenderer, type SlackInteractionAction, type SlackInteractionContext } from "eve/channels/slack";
import { sendInThread, sendPrivately } from "./slack-post.ts";

export const FEEDBACK_ACTION = "steve.reply.feedback";

export const feedbackBlocks = [{
  type: "context_actions",
  elements: [{
    type: "feedback_buttons",
    action_id: FEEDBACK_ACTION,
    positive_button: { text: { type: "plain_text", text: "Helpful" }, value: "helpful" },
    negative_button: { text: { type: "plain_text", text: "Not helpful" }, value: "not_helpful" },
  }],
}];

export const feedbackRenderer = defineSlackRenderer({
  events: {
    async "content.completed"(event, ctx, next) {
      await next();
      if (event.data.phase !== "reply" || event.data.kind !== "text") return;
      const { slack } = ctx.channel;
      // The reply arrived; a missing feedback row is logged and not worth a delivery notice.
      await sendInThread(slack, slack.threadTs, { blocks: feedbackBlocks, fallbackText: "Was this helpful?" });
    },
  },
});

/** Returns `true` when the click was a feedback button. */
export async function handleFeedback(action: SlackInteractionAction, ctx: SlackInteractionContext) {
  if (action.actionId !== FEEDBACK_ACTION) return false;
  const value = action.value === "helpful" || action.value === "not_helpful" ? action.value : "unknown";
  console.info("Reply feedback", { value });
  await sendPrivately(ctx.slack, action.user.id, {
    blocks: [{ type: "context", elements: [{ type: "mrkdwn", text: "Thanks for the feedback." }] }],
    fallbackText: "Thanks for the feedback.",
  });
  return true;
}
