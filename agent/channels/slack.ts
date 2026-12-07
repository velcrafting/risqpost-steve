/**
 * Steve in Slack.
 *
 * Two lanes:
 * - the button lane: clicks on Steve's own buttons go to `handleCardAction`,
 *   and from there straight to the desk;
 *   `/steve` and the Edit form take the same lane: no model, straight to the desk;
 * - the conversation lane: a direct message or a mention starts a model turn.
 *   eve gives each Slack person their own identity, so by default only the
 *   person who asked can approve what the model proposes.
 *
 * Credentials are portable: `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` come
 * from the environment. Another workspace's app adds its own token and signing
 * secret (decision 81). Every request must carry a valid Slack signature.
 */
import { defaultSlackAuth, slackChannel } from "eve/channels/slack";
import { handleAssistantThread } from "../lib/assistant.ts";
import { handleCardAction, handleDigestAction } from "../lib/card-actions.ts";
import { handleSlashCommand } from "../lib/commands.ts";
import { handleEditView } from "../lib/edit-form.ts";
import { startEdit } from "../lib/edit-handoff.ts";
import { feedbackRenderer, handleFeedback } from "../lib/feedback.ts";
import { handleHomeOpened } from "../lib/home.ts";
import { handleShortcut } from "../lib/shortcuts.ts";
import { answerSharedMention } from "../lib/shared-conversations.ts";
import { isDirectMessage } from "../lib/slack-post.ts";
import { handleRoomAction } from "../lib/rooms.ts";
import { handleWarRoomAction } from "../lib/warroom.ts";
import { handleHubAction, handleMemberJoined } from "../lib/hub.ts";
import { handleReasonView, REASON_FORM } from "../lib/reason-form.ts";
import { CONNECT_FORM, handleConnectView } from "../lib/connect.ts";
import { CALENDAR_FORM, handleCalendarAction, handleMoveView } from "../lib/calendar.ts";
import { handleLinkShared } from "../lib/unfurl.ts";
import { handleEntityDetails, handleEntityEdit, isEntityView } from "../lib/work-objects.ts";
import { approvalRenderer } from "../lib/approval-cards.ts";
import { viewedFrom, viewedGuidance } from "../lib/viewed-context.ts";
import { botTokenFor, verifySlackWorkspace } from "../lib/workspaces.ts";

export default slackChannel({
  botName: "Steve",
  credentials: { botToken: botTokenFor, webhookVerifier: verifySlackWorkspace },
  // Keep the wording prompt by the card and send write approvals by DM.
  approvalChannel: interaction => interaction.request.kind === "question" ? "ephemeral" : "direct-message",
  renderers: [approvalRenderer, feedbackRenderer],
  // Channel-first: in a channel or group DM, answer with counts only and send cards to the DM.
  onAppMention(ctx, message) {
    if (isDirectMessage(message.channelId)) return { auth: defaultSlackAuth(message, ctx) };
    if (ctx.edit) return null;
    return answerSharedMention(ctx, message);
  },
  // With `onEvent` defined, eve sends DMs and edits there unless these hooks claim them first.
  // A DM from the agent panel names the conversation the person has open (decision 82).
  onDirectMessage(ctx, message) {
    const guidance = viewedGuidance(viewedFrom(message.raw));
    return { auth: defaultSlackAuth(message, ctx), ...(guidance && { guidance }) };
  },
  onMessageEdited: (ctx, edit) =>
    isDirectMessage(edit.message.channelId) ? { auth: defaultSlackAuth(edit.message, ctx) } : null,
  // The Home tab, the assistant panel (decision 81), and previews of card links (map P13).
  async onEvent(ctx) {
    if (await handleHomeOpened(ctx)) return;
    if (await handleAssistantThread(ctx)) return;
    // Decision 88: a welcome DM when someone joins one of the desk's rooms.
    if (await handleMemberJoined(ctx)) return;
    // Decision 94: a card's Work Object flexpane, for whoever opened it.
    if (await handleEntityDetails(ctx)) return;
    await handleLinkShared(ctx);
  },
  // `/steve` and `/steve time`: answered through the response URL, with no model.
  async onSlashCommand(command, ctx) {
    await handleSlashCommand(command, ctx);
  },
  // The "What's waiting" shortcut: the queue in a private window, with no model.
  async onShortcut(shortcut, ctx) {
    await handleShortcut(shortcut, ctx);
  },
  // The Edit form's submit and cancel (decision 77): checked and filed with no model.
  // Decision 83: the reason form for Hold, Skip and Decline.
  // Decision 90: the /steve connect picker. Decision 93: the reschedule form.
  onView(event, ctx) {
    // Decision 94: an edit saved in a card's Work Object flexpane.
    if (isEntityView(event.raw)) return event.type === "submit" ? handleEntityEdit(event, ctx) : undefined;
    if (event.callbackId === CALENDAR_FORM.callbackId) return event.type === "submit" ? handleMoveView(event, ctx) : undefined;
    if (event.callbackId === CONNECT_FORM.callbackId) return event.type === "submit" ? handleConnectView(event, ctx) : undefined;
    return event.callbackId === REASON_FORM.callbackId ? handleReasonView(event, ctx) : handleEditView(event, ctx);
  },
  async onInteraction(action, ctx) {
    if (await handleFeedback(action, ctx)) return;
    if (await handleDigestAction(action, ctx)) return;
    if (await handleRoomAction(action, ctx)) return;
    if (await handleWarRoomAction(action, ctx)) return;
    if (await handleHubAction(action, ctx)) return;
    if (await handleCalendarAction(action, ctx)) return;
    await handleCardAction(action, ctx, startEdit);
  },
});
