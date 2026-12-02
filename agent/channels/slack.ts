/**
 * Steve in Slack.
 *
 * Two lanes:
 * - the button lane: clicks on Steve's own buttons go to `handleCardAction`,
 *   and from there straight to the desk;
 * - the conversation lane: a direct message or a mention starts a model turn.
 *   eve gives each Slack person their own identity, so by default only the
 *   person who asked can approve what the model proposes.
 *
 * Credentials are portable: `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` come
 * from the environment. eve verifies Slack's signature on every request.
 */
import { slackChannel } from "eve/channels/slack";
import { handleCardAction } from "../lib/card-actions.ts";

export default slackChannel({
  botName: "Steve",
  // A request for approval goes to the person it is for, not to the whole thread.
  approvalChannel: () => "direct-message",
  async onInteraction(action, ctx) {
    await handleCardAction(action, ctx);
  },
});
