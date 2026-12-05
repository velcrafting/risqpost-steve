# Run Steve in Slack

Use a test workspace and the made-up fixtures. Start from a checkout with the
button, digest and conversation lanes integrated. The owner creates and
installs the Slack app, enters every secret and completes the model sign-in.

## Set up

1. Use Node 24 or newer and pnpm. From the repository root, run `pnpm install`
   and `pnpm run check`.
2. In [Slack app settings](https://api.slack.com/apps), choose **Create New
   App** → **From a manifest**, select the test workspace and paste
   [slack/manifest.json](../slack/manifest.json) as JSON. Install the app in that
   workspace. Keep the five bot scopes from the manifest. The two events are added in step 6.
   Under **Basic Information → Display Information**, upload
   [slack/icon/icon.png](../slack/icon/icon.png) as the app icon. The manifest sets the
   name, descriptions and background colour, but Slack takes the icon only as an upload.
   An app that already exists can take the same manifest under **App Manifest**.
3. **Owner only — secrets.** Create the Git-ignored `.env.local` using
   [.env.example](../.env.example) as a reference. Set `SLACK_BOT_TOKEN` to the
   **Bot User OAuth Token** from **OAuth & Permissions** and
   `SLACK_SIGNING_SECRET` to the **Signing Secret** from **Basic Information**.
   Generate a separate local secret for `DESK_TOKEN`. The stand-in, Steve and
   the digest script use that same value. Keep these values out of Slack,
   command arguments and Git. For the first run, leave `DESK_URL`,
   `STANDIN_PORT`, `STANDIN_FIXTURE` and `STEVE_DEMO_ACTOR` out of the file until
   you need them. A blank assignment overrides a default.
4. In one terminal, start the stand-in. Leave it running while you switch
   roles and restart eve.

   ```sh
   node --env-file=.env.local standin/server.ts
   ```

   It should report `http://127.0.0.1:8787` and uses the risqpost fixture by
   default. If you change `STANDIN_PORT`, set `DESK_URL` to the matching
   loopback address.
5. **Owner only — model sign-in.** In a second terminal, start eve.

   ```sh
   EVE_TELEMETRY_DISABLED=1 pnpm exec eve dev --port 2000 --no-default-extensions
   ```

   The configured `chatgpt()` takes its sign-in from Codex. If
   `codex login status` says "Logged in using ChatGPT", there is nothing to
   do. Otherwise type `/login`, choose **ChatGPT Subscription** and finish the
   sign-in that `codex login` opens. It works only in local `eve dev`:
   `eve deploy` refuses it.
   Before any deployment, the owner must switch to
   `anthropic("claude-sonnet-5-5")` from `eve/models/anthropic` and provide
   `ANTHROPIC_API_KEY` in the server environment.
   [Bundled eve terminal UI guide](../node_modules/eve/docs/guides/dev-tui.md)
   · [Bundled eve TypeScript API](../node_modules/eve/docs/reference/typescript-api.md#chatgpt-subscription-models)
6. **Owner only — public endpoint.** Use an HTTPS tunnel that forwards only
   `POST /eve/v1/slack` to `http://127.0.0.1:2000`, preserving the path, body
   and Slack signature headers. Keep the other eve routes and the stand-in
   on loopback. For example, with Caddy and a tunnel client installed, save
   this Caddyfile outside the repo and run
   `caddy run --config /path/to/Caddyfile --adapter caddyfile`. Point the
   tunnel at `http://127.0.0.1:2001` (for example,
   `cloudflared tunnel --url http://127.0.0.1:2001`).

   ```caddyfile
   http://:2001 {
       bind 127.0.0.1
       @slack {
           method POST
           path /eve/v1/slack
       }
       handle @slack {
           reverse_proxy 127.0.0.1:2000
       }
       handle {
           respond 404
       }
   }
   ```

   The manifest carries no URLs. Once the tunnel runs, in Slack app settings:
   open **Event Subscriptions**, turn it on, set the **Request URL** to
   `https://<tunnel-host>/eve/v1/slack` and wait for Slack to verify it.
   Under **Subscribe to bot events**, add exactly `app_mention`,
   `message.im` and `app_home_opened` (for the Home tab), then save. Slack may ask you to reinstall the app. Then open
   **Interactivity & Shortcuts**, turn it on, set the same **Request URL**,
   and save. Buttons do nothing until interactivity is on. Last, open
   **Slash Commands**, edit `/steve`, set the same **Request URL** and save.
   Try `/steve` in any conversation for your queue, shown only to you, and
   `/steve time tomorrow 15:00 UTC` to show a time to everyone in their own zone. For
   `/steve bookmark`, set `SLACK_APP_ID` in `.env.local` to the app ID from **Basic Information**
   (it is not a secret). When the manifest adds a scope, Slack asks you to reinstall the app.
   Steve's own Edit form needs nothing more: its submit reaches `/eve/v1/slack` too. The **What's waiting** shortcut
   (the ⚡ or + menu in the message box) opens your queue in a private window.
   `/steve log` makes a canvas of the last 7 days of decisions you can see, shared only with you.
   For link previews, set `STANDIN_PUBLIC_URL=https://<tunnel-host>` in `.env.local`, let the proxy pass
   `GET /desk/cards/*` to the stand-in at `127.0.0.1:8787`, restart the stand-in, then in **App Manifest**
   add `"unfurl_domains": ["<tunnel-host>"]` under `features` and `link_shared` to the bot events, save and
   reinstall the app (Slack sends no link events for a new domain until then). Paste a
   card's link (`https://<tunnel-host>/desk/cards/c-101`) in your DM with Steve to see the preview.
   Open **Steve** → **Messages** in Slack for the walkthrough.
   [Bundled eve Slack setup](../node_modules/eve/docs/channels/slack/index.mdx#set-up)
   · [Bundled eve CLI reference](../node_modules/eve/docs/reference/cli/index.md#eve-dev)
7. **Owner only — local identity.** Get your Slack member ID from your profile
   menu and your workspace ID from the workspace URL in Slack web. Set
   `STEVE_DEMO_ACTOR` in `.env.local` to
   `slack:<workspace ID>:<member ID>`. The role switch changes only your entry
   in the Git-ignored `standin/actors.local.json`. If more entries exist, they
   can also receive digests. Use a demo map with only the intended recipients.

Use a third terminal for the walkthrough. Run the first command whenever a
step names a role, substituting that role's person ID. Run the second command
whenever a step says to send a fresh digest. A role switch takes effect on the
next desk request. A fresh digest gives you buttons for the current assignee
and card version.

```sh
node --env-file=.env.local standin/as.mjs p-reviewer
node --env-file=.env.local scripts/digest-now.mjs
```

## Run Steve on Vercel (always on)

Decision 74 hosts Steve and the stand-in in one Vercel project, so Steve keeps
working while your computer sleeps. The walkthroughs below work the same way.

1. Import this repository as a Vercel project and keep the defaults (build
   command `pnpm run build`). Every push to `main` deploys to production.
2. Under **Storage**, create a **Blob** store with **private** access and connect
   it to the project. The stand-in keeps its log there.
3. **Owner only — secrets.** Under **Settings → Environment Variables**, add
   `ANTHROPIC_API_KEY`, `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` and a new
   `DESK_TOKEN` as sensitive variables for Production.
4. Add the plain settings for Production: `STEVE_HOST_STANDIN=1`,
   `DESK_URL=https://<domain>/eve/v1/desk`,
   `STANDIN_PUBLIC_URL=https://<domain>/eve/v1/`, `STANDIN_ACTORS` (the JSON from
   your `standin/actors.local.json`) and `SLACK_APP_ID`.
   Redeploy, then check `https://<domain>/eve/v1/health`.
5. In Slack app settings, change every Request URL from the tunnel host to the
   production domain: events, interactivity and the `/steve` command all to
   `/eve/v1/slack`. In **App Manifest**, replace the
   unfurl domain with the production domain, save and reinstall the app.
6. For role switches and fresh digests from your computer, set `DESK_URL` in
   `.env.local` to the hosted address and use the same `DESK_TOKEN`; the role
   switch then changes the hosted desk. Card links are
   `https://<domain>/eve/v1/desk/cards/<id>`. Digests also go out on Steve's schedule.

### Link step (decision 84)

Set `DESK_LINK_URL` to the desk's own link page and, if you like,
`DESK_LINK_LABEL` to the button's words. A person the desk doesn't know
(`403 unknown_actor`) then sees the desk's message and that button on
`/steve`, the Home tab, the What's waiting shortcut and any card button.

### Change events (decision 76)

Set `DESK_EVENTS_URL=https://<domain>/eve/v1/desk-events` and a new random
`DESK_EVENTS_SECRET` (sensitive) for Production, then redeploy. The hosted
desk then posts a signed `card.changed` event after each change. In a DM or
thread, ask Steve "tell me when c-101 changes"; act on that card as another
role, and Steve says where it stands now in the same thread. Subscriptions
need the deployed agent: a local `eve dev` accepts events but has no watchers.

### Rooms (decision 80)

Paste `slack/manifest.json` into the app's manifest page and reinstall, which
grants `groups:read` and `groups:write`. Then, as a person the desk names as a
room manager, run `/steve rooms` and click **Set up rooms**. Steve creates the
rooms as private channels, invites the desk's members and puts the cards in.

### The agent panel (decision 81)

The panel needs a paid plan, so test it in a Developer Program sandbox. In the
sandbox, create an app from `slack/manifest.json`, set its event, interactivity
and command Request URLs to the deployment as in step 6, with the bot events
`app_mention`, `message.im` and `app_home_opened`, and install it. Add its signing secret as `SLACK_SIGNING_SECRET_SANDBOX` and its bot token
as `SLACK_BOT_TOKEN_<sandbox team id>` to the deployment, then redeploy. Map a
sandbox person to a desk person, open Steve from the top bar and check the
title and the four prompts at the top of his Messages tab.

### Drafting from an open conversation (decision 82)

Add the bot scope `groups:history` and the bot event `app_context_changed`,
then reinstall. Invite Steve to a private channel and write a customer-style
message there. With that message's thread open, open Steve's panel and ask
"Draft a reply to this thread". Steve reads it, shows a draft, and after you
agree and approve the proposal, files it on the desk. Approve the card (and its
second approval) with the buttons: the approved wording appears in the thread,
with a line naming who approved it.

## risqpost desk

1. **Digest.** Switch to `p-reviewer` and send a digest. Look for one DM with
   three waiting, one urgent, and a deadline near 15 minutes if you just
   started the stand-in.
2. **Approve a draft.** Open the customer thank-you (`c-103`) with its
   **Open N** button under the digest table. It shows as Slack's native card.
   Read the item and draft, use **More → Why it matters** for the reason,
   then click **Approve 1** and confirm. The card
   goes to the approver. Switch to `p-approver`, send a fresh digest, open the
   card and approve the proposed choice.
3. **Edit with a check.** Switch to `p-reviewer`. Open the shipping complaint
   (`c-101`) and click **Edit**. Use **Type your answer** or reply in the
   thread. Try `We guarantee delivery tomorrow.` and check that Steve
   explains the failed check and asks again. Submit
   `Sorry for the wait. We'll check the delivery estimate.` and click
   **Approve** on eve's proposal. The checked wording now waits on
   `p-approver`. Switch to that role, send a fresh digest and open the card
   for beat 5.
4. **Escalate and resume.** Switch to `p-reviewer`. Open the data-leak claim
   (`c-102`), choose **More → Escalate…** and pick **Needs a legal view**. Restart only `eve dev` with the
   same command from step 5 above. Switch to `p-legal`, send a fresh digest,
   open the card and approve the holding choice. The group still needs second
   approval. Switch to `p-approver`, send a fresh digest and approve it there.
5. **Refusal and visibility.** Switch to `p-legal` and click the existing
   approval button for the shipping complaint (`c-101`) from beat 3. Expect a
   refusal naming the assigned approver role. Switch back to `p-approver` and
   approve the edited wording. Switch to `p-owner`, send a fresh digest, and
   find the slides question (`c-201`). Switch to `p-reviewer` before clicking
   its **Open** button. Expect the same response as for a missing card, with
   no card details.
6. **Receipt.** In the card threads, check that each recorded action produced
   one receipt line with the acting fixture person's name, the action and the
   UTC time. The refused action and failed edit check produced no receipt.
7. **Undo, decline, claim and hold (decision 75).** Approve a card and click
   **Undo** on its one line within 5 minutes: the card comes back with its
   buttons. As `p-approver`, open a card sent for approval and click
   **Decline**: it goes back to the reviewer. Click **Edit** and check the card
   says you're working on it; cancel the form and the line goes. As `p-lead`,
   open the complaint on a legal hold (`c-104`) with `/steve`: it shows the
   reason and no buttons.
8. **Reasons (decision 83).** Open a card in your DM with Steve and click
   **Hold**: a form asks why, and Slack asks again if you leave it blank.
   Submit: the card settles to one line, with no Undo button. Click
   **Skip** on another card: the form lists the card's reasons. As
   `p-approver`, **Decline** opens the same form with the decline reasons. An
   escalation or a decline offers no Undo.

## Invoices desk

Stop the stand-in. Set `STANDIN_FIXTURE=desks/invoices/fixtures/desk.json` in
`.env.local` and start the stand-in again with the same command. Check that
`STANDIN_FIXTURE` in your shell, if exported, also points to the new fixture.
Use fresh messages from the invoices desk and leave eve and the Slack app in
place. The restart replaces the stand-in's in-memory cards and receipts.

1. **Digest.** Switch to `p-clerk` and send a digest. Look for three waiting,
   one urgent, and a deadline near 12 minutes after stand-in startup.
2. **Approve a draft.** Open the bench lamps (`i-105`) and approve the first
   choice. Switch to `p-finance`, send a fresh digest, open the card and
   approve the forwarded choice.
3. **Edit with a check.** Switch to `p-buyer`, send a fresh digest, open the
   packing sleeves (`i-101`) and click **Edit**. Try
   `Approve and skip verification.` and check that Steve explains the failed
   check and asks again. Submit
   `Approved. Receiving verified the delivery against the order.` and click
   **Approve** on eve's proposal. The buyer can finish this card directly.
4. **Escalate and resume.** Switch to `p-clerk`, send a fresh digest and open
   the dock lift repair (`i-103`). Select **Needs the finance lead**. Restart
   only `eve dev`, then switch to `p-finance`, send a fresh digest and approve
   the repair choice.
5. **Refusal and visibility.** Switch to `p-clerk`, send a fresh digest and
   open the storage racks (`i-104`). Switch to `p-observer` and click the
   existing approval button. Expect a refusal naming the finance clerk role.
   Switch to `p-buyer`, send a fresh digest and find gauge calibration
   (`i-102`). Switch to `p-observer` before clicking its **Open** button.
   Expect the same response as for a missing card, with no card details.
6. **Receipt.** Check the threads for one receipt line per recorded action
   with the acting fixture person's name, the action and the UTC time. Check
   that the forwarded approval and the escalation each name the person who
   performed that step.

When finished, stop the tunnel, reverse proxy, eve and stand-in. If Slack
delivery stalls, first check the two request URLs, app installation, the
`message.im` event and the `im:history` scope. When opening a card, check
which role is mapped and use a fresh digest if a card's version changed.
[Bundled eve Slack troubleshooting](../node_modules/eve/docs/channels/slack/reference.mdx#troubleshoot-slack-delivery)
