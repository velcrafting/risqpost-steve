# Decisions

Record dated project decisions and their evidence here.

## 2026-12-02

Made by the project owner unless marked as proposed.

1. **A separate project.** Steve is his own repository, open source, beside the private risqpost platform. He is a public face for risqpost.
2. **The name is Steve,** and the repository is `risqpost-steve`. "eve" is inside the name.
3. **Core and desks.** The core carries any decision. A desk plugs in one source through a small contract. risqpost is the first desk; the engine stays behind its own API.
4. **Built on eve,** and entered in the eve Builder Challenge (closes 11 December 2026).
5. **People decide.** Steve never posts or decides for anyone.
6. **A desk is an eve extension.** eve's bundled documents (`node_modules/eve/docs/extensions/index.md`, version 1.6.1) describe an extension as a package of tools, connections, skills and schedules that an agent mounts from npm or a workspace. The risqpost desk can therefore ship as its own package later. **Proposed:** for the first version, desks stay in this repository.
7. **eve is pinned at 1.6.1,** with `ai` 7.0.187 and `zod` 4.6.7, on Node 24 or newer. `eve info` reports no errors and `eve build` succeeds on the starter agent. No model or Slack app is connected yet.
8. **Licence:** Apache-2.0, the same as eve. `LICENSE` holds the standard text.
9. **eve command-line telemetry is off for project commands.** Run them with `EVE_TELEMETRY_DISABLED=1`, or run `eve telemetry disable` once on the machine.

## 2026-12-02, architecture (by the lead; see `docs/architecture.md`)

10. **Two lanes.** Clicks go straight to the desk with no model call. Words go through a model, and anything the model proposes to write waits for the person's approval. Neither lane writes without a person's click.
11. **Steve keeps no state.** The desk holds every card, rule and record. A button's value carries the card id and version.
12. **The desk maps identity both ways.** Steve sends the Slack actor; the desk says who that is and who has something waiting. Steve keeps no list of people.
13. **An edit runs in the conversation lane,** because eve 1.6.1 passes a modal's submission only to its own question and approval controls (`SlackAnswerSubmission` in the Slack channel's types). eve's question control supplies the modal.
14. **eve's built-in tools are off** (`defaultTools: false`). Steve reads text written by strangers and holds only the desk.
15. **Slack scopes:** `app_mentions:read`, `chat:write`, `im:history`, `im:write`. eve's default list for a self-managed app is wider; the build must show Steve runs on this one.
16. **One desk per deployment** for the first version. A second desk is a second fixture, served by the same stand-in.
17. **The stand-in is contract-first.** The desk contract is neutral: nothing in it is about posts or brands. An adapter to a real engine is separate work.
18. **Roles:** the lead wrote the design and the plan; Claude Opus stewards the build; Codex on GPT Sol (high, Fast) builds each package.

## 2026-12-02, P01 contract tooling

- **Compiler for generation and type-checking.** Keep TypeScript 7 and implement generation and OpenAPI validation locally, or pin TypeScript 5.9.3 and use the permitted `openapi-typescript` 7.13.0. Chose the latter. The generator validates OpenAPI 3.1 and needs the TypeScript 5 compiler API, which TypeScript 7 does not supply. This is a reversible development dependency change.
- **Problem check entries.** Preserve the old handwritten `CheckResult["checks"]` shape, or generate the open object shape declared by `Problem.checks.items`. Chose the contract shape. A desk can report the more specific check fields, but consumers of `Problem.checks` must narrow them before use. The steward can take a schema-tightening proposal to the lead if the narrower shape is required.
- **Compiler decision superseded by steward ruling: no TypeScript change, no new dependency.** Keep `typescript` at `7.0.2`, generate types for the desk contract's schema subset with Node, and check the contract structure in the tests.

## 2026-12-02, P02 stand-in desk

19. **Second approval shows the proposed wording.** The contract has no field for a pending selection. The stand-in could show all original choices or put the submitted choice in the existing `choices` field. It shows the submitted choice, including checked edits, so the next person can approve the wording that was sent. The card still reports the actions the rules allow.
20. **Malformed check requests use `422 invalid_request`.** The fixed contract defines a `Problem` with that code, but `checkEdit` does not list a response for malformed input. The options were to use the existing validation code or treat malformed input as a valid check result. The stand-in uses the validation code and leaves the fixed contract for the lead to reconcile.
21. **Legal routing stays explicit.** The urgent fixture card's explanation describes Legal review, but the fixture has no card-level routing requirement. The stand-in could infer a requirement from the display text or apply the explicit escalation rule. It uses the escalation action and applies the group's second approval rule when a Legal recipient is outside the approver list.
22. **Actor map changes preserve the running desk.** The live role switch can reload the map per request or restart the desk. The stand-in reloads the local map per request so the new actor mapping can see prior decisions. Each mapped person gets at most one digest, using their first mapped actor. A receipt replay requires the original actor, mapped person, card, operation, and body.

## 2026-12-02, P03 drawing

23. **Escalation select values.** An option could carry just the reason ID or the card and reason together. eve 1.6.1 delivers the selected value with no separate card reference. Each option carries JSON with `cardId`, `version` and `reasonId` so a click can be handled without stored state. The button lane reads it from `selectedOptionValue`. **Hard to reverse after posting.** Keep decoding existing values if the format changes.
24. **Desk text in Slack.** eve 1.6.1 renders even unstyled `CardText` as `mrkdwn`. Escaping Slack's control characters protects mentions, and plain text also preserves formatting characters in the desk's wording. The posting lanes use `toSlackMessage` for plain section text and a fallback with `mrkdwn: false`.

## 2026-12-02, steward rulings on wave 1

25. **P01: no TypeScript change.** The builder first moved `typescript` from 7.0.2 to 5.9.3 to use `openapi-typescript`. The brief allowed only the new dev dependency, so the steward sent it back. The merged generator has no dependency, TypeScript stays at 7.0.2 and the lockfile is unchanged.
26. **P01: `Problem.checks` follows the contract.** Accepted. Generated as `Array<Record<string, unknown>>`, because the contract declares bare objects there.
27. **P02: decisions 19 to 22 accepted.** 19 and 21 follow the rules table. 20 uses an existing code. 22 stays inside `standin/`.
28. **P03: decisions 23 and 24 accepted.** The escalation option value is a superset of `CardRef`, so `decodeCardRef` still reads it. P04 reads `reasonId` from it. **Not verified:** how Slack shows escaped `&`, `<` and `>` in `plain_text` sections. Check this in the live run (`toSlackMessage`).

### For the lead (proposed, not changed)

- **`Problem.checks.items`** is a bare object, but `CheckResult.checks.items` is exact (`id`, `passed`, `message`). Proposal: make `Problem.checks` reference the same item schema.
- **`checkEdit` lists no `422` response** for a malformed body. The stand-in returns `422 invalid_request` (decision 20). Proposal: add that response to the contract.

## 2026-12-02, model (owner)

29. **The model, for now, is the owner's ChatGPT subscription.** `agent/agent.ts` uses `chatgpt()` from `eve/models/openai`, which defaults to `gpt-6-luna-fast` (`node_modules/eve/docs/reference/typescript-api.md`, "ChatGPT subscription models"). `reasoning: "high"` and `defaultTools: false` are unchanged. This is temporary and works only in local `eve dev`: `eve deploy` refuses a `chatgpt()` model. The owner signs in through `/login` in `eve dev`. Before any deployment, swap to `anthropic("claude-sonnet-5-5")` from `eve/models/anthropic`, with `ANTHROPIC_API_KEY` set in the server environment. A Claude subscription login is not offered by eve 1.6.1.

## 2026-12-02, P05-digest

- **The one-shot entry point needs a strip-compatible desk client.** Node 26 rejects the parameter properties in `DeskProblem` in the fixed `agent/lib/desk-client.ts` with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`. That client could be transpiled before running the script, or the steward could declare and assign its two fields explicitly. The latter keeps the repository's direct Node entry points working without a build step. P05 keeps the fixed file intact, loads the default client only when needed, and tests the sender with the in-process stand-in. The source entry point is blocked on Node 26 until the steward applies the field change.

## 2026-12-03, fixed-file repair (approved by the owner)

30. **`DeskProblem` declares its fields.** Node 26 strips types and rejects TypeScript parameter properties (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`). So `agent/lib/desk-client.ts` could not load in tests or in `scripts/digest-now.mjs`. The owner approved a change to this fixed file: the class declares `status` and `problem` and assigns them in the constructor. Behaviour and API are unchanged. Found by P04 and P05.

## 2026-12-02, P04-button-lane

31. **Native test loader.** The fixed `agent/lib/desk-client.ts` uses constructor parameter properties, which the gate's strip-only Node runner rejects once P04 imports the desk client. The options are to assign the two readonly properties explicitly in `DeskProblem` or change the test runner to emit JavaScript. The explicit assignments preserve behavior and need no tooling change. P04 leaves the fixed file alone for the steward to correct and uses compiler-emitted JavaScript for supplemental verification.
32. **Unavailable card.** The hook exposes the clicked message timestamp and action, without the original message blocks. Replace the clicked message with a neutral notice and tell the clicker privately. Keeping unrelated controls in a digest would require fetching or reconstructing that message. The clicked digest message loses its other controls on this path.
33. **Thread receipt.** `drawReceipt` can include a separate routing line. Use only its summary for this package to keep the thread to the required one line per recorded action. The desk keeps the next person on the receipt, and the reassigned card shows its history when opened.
34. **Repeated delivery.** The desk returns the same receipt on a retry, without saying whether this was the first result. The options are to keep retries stateless or add delivery state to suppress a repeated Slack line. Keep Steve stateless so a retry can recover missed delivery. The desk records one receipt, and Slack may deliver its line again.
35. **Ambiguous write outcome.** A closed connection that refuses the request can be reported as no write. If a response can have been lost after the write, leave the controls and report that Steve could not confirm the action. A retry uses the same desk key. If the desk already returned a receipt and Slack fails, report the recorded action and the Slack failure.

## 2026-12-02, P07-second-desk-and-live-run

36. **Existing subject-word matches.** The options were to allow the existing wording, edit it outside P07's file scope, or keep the test strict and report the matches. Kept the strict test. On the P07 base, it flags `post` in `agent/instructions.md:8` and in `agent/lib/card-actions.ts:6` and `:55`. The steward can coordinate subject-neutral wording with the file owners and rerun the gate.

## 2026-12-03, steward rulings on wave 2

37. **P04: decisions 31 to 35 accepted.** 31 was settled by decision 30. 33 follows the acceptance test: one thread line equal to `receipt.summary`, so the thread does not show `drawReceipt`'s "Now with" line. 32 and 34 are trade-offs P08 should check: an unavailable card replaces the whole clicked message, which can be a digest, and a repeated Slack delivery can repeat the thread line while the desk records once.
38. **P05 accepted.** Its desk-client blocker was resolved by decision 30. `scripts/digest-now.mjs` reads `DESK_URL`, `DESK_TOKEN` and `SLACK_BOT_TOKEN` (eve's `callSlackApi` falls back to `SLACK_BOT_TOKEN`). Run it with `node --env-file=.env.local`, as `docs/run-live.md` says.
39. **P07: decision 36 accepted.** The strict subject-word test stays. After P04 merged, the only hit left was "post" in `agent/instructions.md` line 8. The steward changed "never post or send anything" to "never send anything". The meaning is the same. P06 owns that file next.

## 2026-12-03, P06-conversation-lane

40. **Question control.** The options were a custom modal or eve's question control. Re-export eve's `askQuestion` from `agent/tools/ask_question.ts` as the one opt-in tool. Keep `defaultTools: false` and eve's requester-only approval.
41. **Edit handoff.** The standalone P04 handler test requires its Edit placeholder and forbids a session call. The options were to replace that assertion or give the Slack channel an explicit handoff. Wire `startEdit` in the production channel and preserve the standalone handler's behavior. eve supplies the signed clicker's auth and thread to `ctx.send`.
42. **Thread replies.** The options were to add channel message subscriptions or use the existing DM and mention events. Keep the current scopes. Show the wording prompt privately in the card's thread and use DMs for write approvals. An unmentioned reply works in a DM thread. In a shared channel, the editor can use the modal or mention Steve in the reply. With private approval routing enabled, eve delivers typed replies as steering, so the instructions accept wording supplied that way.
43. **Eval isolation.** The options were to grant tool replacement on the regular agent or create a temporary local eval app. Use the temporary app with the same model, instructions and tools, a local-only stub grant, and a dummy desk endpoint. The owner runs the model evals separately from the gate.
44. **Model-free connection test.** The options were to assert the hook outputs in isolation or run eve's OpenAPI client with a test session and an in-process desk. Use the pinned client to exercise eve's documented `providedArguments` behavior over fake transport, since the public direct tool surface omits deferred connection tools. Assert the approval policy separately.

## 2026-12-03, steward rulings on wave 3

45. **P06: decisions 40 to 44 accepted,** with these notes.
    - 41: Edit reaches `startEdit` through a third argument of `handleCardAction`, which the Slack channel passes. The brief's intent is kept: a click starts one turn in the card's thread, as the clicker.
    - 42: a question now goes to the card's thread as an ephemeral message, and write approvals still go by direct message. **Not verified:** whether **Type your answer** opens its modal from an ephemeral message. Check this in the live run.
    - 44: the connection test imports eve's internal `dist/src` modules. It is tied to eve 1.6.1 and must be rewritten on any eve upgrade.
46. **P06 repair by the steward.** The acceptance test "`eve info` shows no tool other than the desk's and the question tool" was checked by hand only. `tests/conversation/tools.test.mjs` now runs `eve info --json`, expects `tools` to be exactly `["ask_question"]`, and expects `agent/connections/` to hold only `desk.ts`. It fails when a tool is added.
47. **`eval` script added:** `EVE_TELEMETRY_DISABLED=1 node evals/run.mjs`. The evals call the model, the owner's ChatGPT subscription, so they are not part of `pnpm run check`. The owner runs `pnpm run eval`.
48. **Evals run with the owner's approval (2026-12-03).** First run: 3 of 4 passed. In `conversation/0001`, after a failed check Steve asked for new wording in a plain reply, not with the question control. No write happened. Steward repair in `agent/instructions.md`: after a failed check, ask again with `ask_question`, never in a plain reply. Second run: 4 of 4 passed, 33 of 33 gates. Each run printed eve sandbox warnings because `just-bash` is not installed. Steve has no sandbox tools, and the warnings did not affect any result.

## 2026-12-03, P08-integration

49. **Slack helper imports.** Keep a compatibility module or update the sole caller and remove the duplicate module. Updated the import in `agent/lib/digest.ts` as part of the merge into `slack-post.ts`. Kept each delivery path's error handling.
50. **Fixed contract wording.** Remove the first desk's examples from the `CardSummary.group` and `Card.item.text` descriptions, or keep the fixed contract and report both with an expected failure. Kept the fixed contract. The repository guard exempts those two exact strings and the strict contract test reproduces the defect. The lead can approve neutral wording for the fixed contract.
51. **Edit and receipt evidence.** Run a live conversation or stop at the model-free hand-off and desk receipt. Used the signed click, a stub turn boundary, and the real desk client. Kept live question, approval and edit receipt delivery open and cited decision 48 for the steward's completed evals.

## 2026-12-03, steward rulings on wave 4

52. **P08: decisions 49 to 51 accepted.** Two small edits outside its file list are accepted. `agent/lib/digest.ts` changed only its import, which the helper merge needs. `tests/conversation/tools.test.mjs` gained two stricter assertions: `eve info` is ready and reports no errors. The six beats pass on fixtures for risqpost. On invoices, beats 1, 2, 4 and 6 pass. The test confirmed both trade-offs from decision 37.

### For the lead (proposed, not changed)

- **The contract names the first desk.** `CardSummary.group` ("For risqpost, the account") and `Card.item.text` in `contract/desk.openapi.json` use the first desk as examples. This breaks architecture rule 5. Proposal: neutral wording. Then the expected failure `the fixed desk contract describes fields without subject examples` in `tests/e2e/repository.test.mjs` becomes a normal test.
- **Decision 37 trade-offs, now shown by the end-to-end test.** Clicking an unavailable card replaces the whole digest message. A replayed click repeats the thread line. Both need a lead ruling: accept them, or plan a change.

## 2026-12-03, Slack manifest repair (steward)

53. **The manifest carries no URLs.** Slack refused to create the app from `slack/manifest.json` ("We can't translate a manifest with errors"). The steward removed the top-level `$type`, both placeholder `request_url` fields and the `interactivity` block, and added `bot_user.always_online: true`. Scopes and events are unchanged. The owner sets the Request URL for **Event Subscriptions** and **Interactivity & Shortcuts** in Slack once the tunnel runs (`docs/run-live.md`, step 6). The manifest test now checks that no URL and no `$type` are present. **Not verified:** that Slack accepts this manifest. Only the owner can try it.
54. **The manifest carries no event subscriptions.** Slack rejects `event_subscriptions` without a Request URL unless socket mode is on. So the manifest now holds only the app, the bot user and the four scopes. In step 6 the owner adds exactly `app_mention` and `message.im` with the real URL, and turns on interactivity. Architecture rule 7 is unchanged. The manifest test checks the scopes and that no event subscription is present. The events now live in `docs/run-live.md`.

## 2026-12-04, Slack features build (map P01 to P18)

The owner approved the build order in the "Steve in Slack" map. These records use the map's package numbers, written as "map P01" so they don't clash with the first build plan.

55. **Map P01: identity.** The short description is "St. Eve, patron saint of cross-functional work. Brings you the decision; never makes it." (option A; the owner may still swap in option B, a one-line change). The long description explains what Steve does and ends with the St. Eve note. The background colour is `#14454c`. The icon is a gold halo over "eve" (`slack/icon/icon.svg`, rendered to a 1024-pixel `icon.png`); Slack takes icons only as an upload, so `docs/run-live.md` step 2 says where. The display name stays "Steve". No scope changes.

56. **Map P02: the calm card.** A card is now raw Block Kit, not eve's `Card` builders, because the calm card needs `rich_text`, an overflow menu and a `confirm` dialog, which eve 1.6.1's builders don't offer. Layout: bold title; one context line with 🔴 for urgent and the deadline; the item as a `rich_text` quote with its author; the choices as an ordered list; one actions row with "Approve 1" (primary), "Approve 2", Edit and a ⋯ menu (Why it matters, View original, Hold, Skip, Escalate…). The group name is gone. Each Approve asks once in Slack's confirm dialog, which quotes the choice. A hand-off note (`history_note`) keeps its own quiet context line, because the next approver needs it.
    - **Local time.** Every deadline is a Slack `<!date^…>` token followed by ", in your local time". The token's fallback and the notification text say UTC. The token is built from the desk's `due_at`, never from desk text.
    - **Desk text.** Title, item, author and choices go into `rich_text`, which Slack shows literally, so they are not HTML-escaped (escaping would show `&amp;`); broadcast words still get a zero-width space. Context lines are mrkdwn, so the hand-off note keeps decision 24's escaping. Notifications keep it too.
    - **Escalate.** Slack's overflow menu holds at most five options, so Escalate… shows the reason picker privately under the card. Each reason's value adds `cardTs`, the card message, so a pick redraws the card itself and threads the receipt under it, then deletes the picker through `response_url`. `decodeCardRef` still reads earlier values (decision 23).
    - **Earlier cards keep working.** The Hold and Skip buttons and the escalation select on cards posted before this change are still handled.
    - **View original** shows only for an `https:` link from the desk. Slack opens it; Steve records nothing.
    - **Not verified until the live review:** overflow and confirm behaviour in the owner's Slack client, the ephemeral picker in a DM, and how a `<!date>` token reads on the owner's devices.
57. **Map P03: settled cards, the digest and feedback.**
    - **Settled card.** After a recorded action, the clicked card shrinks to one line with a View receipt button, for example "✅ Approved 1 by you · <title>". The line comes from the desk's receipt (`outcome`, `next`) and the clicked button's label ("Approve 1"), which Slack sends with the click. Steve still keeps no state: the title comes from one `getCard` after the write. A card opened after it was settled shows "✅ Done" or "⏸️ Held" the same way. The thread receipt line is unchanged (decision 33).
    - **View receipt** calls `listActivity` and shows the desk's lines privately. It writes nothing.
    - **Digest.** "N waiting for you" in bold, one context line ("🔴 1 urgent · The oldest is due …, in your local time"), then each card: its title as plain text with Open beside it, and a context line with urgency, the deadline in local time and the group. Urgent cards come first even if a desk sends them in another order. The notification text says UTC.
    - **Feedback.** Slack's `feedback_buttons` go under each written reply through an eve renderer. A click is logged as "helpful" or "not_helpful", with no person or text, and thanked privately. Nothing is stored.
58. **Map P04: channel-first, cards only in DMs.** A mention in a channel or group DM (any conversation id that doesn't start with `D`) starts no model turn. Steve asks the desk what waits for that person and answers in the thread with counts and status only: "@person 3 waiting for you, 1 urgent. The oldest is due …, in your local time. Sent to your DM." The digest, with its Open buttons, goes to the person's DM. A person the desk doesn't know, or a desk outage, is answered privately. Open clicked in a shared conversation sends the card to the clicker's DM. A mention in a DM still starts a conversation turn.
    - **Why no model in channels.** A model turn could quote a card in the channel. A fixed reply can't, and the tests check every card string in the fixture against everything posted in the channel. The desk still owns visibility; channel membership grants nothing.
    - **Trade-off.** Questions in words ("why is this urgent?") work only in a DM for now. Linking a channel to a desk group stays held (map, "Cards posted in a channel").
    - **No new scope.** Mentions already arrive with `app_mentions:read`; replies use `chat:write`; the DM uses `im:write`.
59. **Map P18: deadline nudges.** `agent/schedules/nudges.ts` runs every 15 minutes, 08:00 to 17:59 server time on weekdays, the digest's days. It asks the desk who has cards waiting, and sends each person one DM listing the cards due 45 to 60 minutes from now: the title with Open beside it, and "⏰ Due in about an hour: …, in your local time". No model runs. Steve keeps no record of what he sent: each run covers its own 15-minute window of due times, so a card is nudged once. A run that fails or is skipped loses that window's nudges; the digest still lists the card. **Hard to change later without state:** the cron interval and `NUDGE_EVERY_MINUTES` must stay equal, which the schedule enforces by building its cron from the constant. Quiet hours and per-person settings stay with the desk; when the desk has them, it can leave a person out of `listDigests`.
60. **Map P05: records for the approved Slack scopes.** The owner approved each scope below in the "Steve in Slack" map (3 and 4 December 2026). This record comes first, as rule 7 of the architecture and the project rules require. Each scope is added to `slack/manifest.json` and to the manifest test only by the package that uses it, and the owner reinstalls the app to grant it. None of them lets Steve read messages beyond those sent to him.

    | Scope | Package | What Steve does with it | What it does not allow |
    |---|---|---|---|
    | `commands` | map P07, P09 | `/steve` and `/steve time`; with shortcuts, the shortcut menu | Reading any conversation |
    | `assistant:write` | map P08 | The agent label, side panel, suggested prompts, thread titles and status | Reading channels; the panel tells Steve the viewed channel's ID only |
    | `reactions:write` | map P11 | ✅ on a digest once everything in it is done | Seeing other people's reactions (`reactions:read` stays held) |
    | `pins:write` | map P11 | Pin a digest the person asks to keep | Reading pins elsewhere |
    | `bookmarks:write` | map P11 | Bookmark a desk queue in a channel when someone asks | Reading the channel |
    | `canvases:write` | map P12 | A weekly decision-log canvas built from the desk's receipts | Reading other canvases; the desk stays the source of truth |
    | `links:read`, `links:write` | map P13 | Unfurl a pasted link to the desk's own registered domain as a live card | Unfurling any other domain; Slack sends only registered domains |
    | `lists:write` | map P15 | A read-only Slack List mirror of the queue | Taking decisions from the List; the desk stays the source of truth |

    Held scopes stay out: `channels:history`, `groups:history`, `mpim:history`, `files:read`, `files:write`, `users:read`, `reactions:read` and search. Changing that needs a new record.
61. **Map P06: the Home tab.** The manifest turns the Home tab on, and the owner adds the `app_home_opened` event in step 6 of `docs/run-live.md`. No scope is needed. When a person opens the Home tab, Steve asks the desk for that person's waiting cards and publishes them with `views.publish`: "N waiting for you", urgency and the oldest deadline in local time, then each title with its status line. With nothing waiting it says "Nothing is waiting for you. Even St. Eve takes the afternoon off." No model runs.
    - **No Open buttons on the Home tab.** eve 1.6.1 drops clicks that don't come from a message in a conversation (`parseBlockActionsPayload` needs a channel and a message), so a Home tab button would never reach Steve. One link button, "Open my cards", opens the DM through `https://slack.com/app_redirect`, built only from well-formed Slack IDs. Map P14 may lift this.
    - **No recent receipts.** The desk contract has no "recent activity for a person" operation, and Steve keeps no state, so the Home tab can't list recent receipts. **Proposed for the lead:** a contract operation for a person's recent receipts.
    - **Hooks.** Defining `onEvent` would route DMs and edits there (eve's handler order). `onDirectMessage` keeps the default DM behaviour, and `onMessageEdited` passes on edits in DMs only, in line with map P04.
62. **Map P07: `/steve` and `/steve time`.** The manifest adds the `commands` scope (decision 60) and one command, `/steve`, with no URL; the owner sets its Request URL in step 6 of `docs/run-live.md` and reinstalls the app to grant the scope. No model runs for either.
    - **`/steve`** (or `/steve waiting`) asks the desk what waits for the person and shows the digest only to them. A person the desk doesn't know sees the desk's words; nothing else is shown. **Open** on that private digest sends the card to the person's DM when used outside a DM, as in decision 58.
    - **`/steve time`** reads `[today|tomorrow|YYYY-MM-DD] H[:MM][am|pm] ZONE` and shows the conversation "🕒 Time from @person: <date token>, in your local time." Only the parsed instant is shown, never the typed text. A zone is required: `UTC`, an offset such as `+01:00`, or a name such as `Europe/Paris`. Steve can't see a person's time zone without `users:read`, which stays held. Without a day, the time is today in the typed zone, even if it has passed. A bad entry is answered privately with the help text.
    - **Response URL, not `chat.postMessage`.** Both answers go through the command's response URL (only `hooks.slack.com`). It works in any conversation, also where Steve is not a member, and needs no new scope. The URL lasts 30 minutes and is never logged.
    - **Not verified until the live run:** how Slack shows an `in_channel` answer from a response URL, and the private digest's Open button in a channel Steve isn't in. If Slack refuses "Sent to your DM." there (`chat.postEphemeral` needs membership), the card still reaches the DM.
63. **Map P09: the What's waiting shortcut; the message shortcut is held.** The manifest adds one global shortcut, `steve.waiting`, under the `commands` scope from decision 62. Interactivity's Request URL carries it. It opens a private window (`views.open`) with the Home tab's view of the person's queue, and "Open my cards" links to their DM with Steve. No model runs and no message is sent.
    - **Message shortcut "Escalate with Steve": held.** The desk contract has no operation that takes in a new item, so Steve can't turn an arbitrary message into a card, and the desk owns that rule. Escalating an existing card is already in the card's ⋯ menu. eve 1.6.1 also passes a message shortcut only the message's text, not its blocks, so Steve can't tell which card a message is. **Unlocks it:** a desk intake operation in the contract (a lead decision).
64. **Map P10: streaming replies, held for the lead.** eve 1.6.1 already shows "Writing a reply..." in the thread status once a reply passes 280 characters, and posts the reply when it is finished. Two facts block a safe streaming renderer:
    - **Phase is unknown while text streams.** A `content.delta` record carries only `partId`, `kind` and `delta` (`eve/dist/src/protocol/session-events/families/content.d.ts`). Whether the part is the reply or narration before a tool call is known only at `content.completed` (`phase`). A streamed message could turn out to be narration that eve otherwise keeps in the status line.
    - **A stream needs state across events.** Slack's streaming calls need the stream's message `ts` between deltas. Steve keeps no state (architecture rule), and a durable turn can resume in another process, which would leave a stream open.
    - **Unlocks it:** eve reporting the phase on `content.delta`, or a lead ruling that in-process stream state is allowed, with eve's normal reply as the fallback when it is lost.
65. **Native Slack blocks for the card and the digest.** The owner chose Slack's native blocks after a live test in their free workspace on 4 December 2026 (`card` and `table` both render in a DM; the `<!date>` token works in a card's subtitle and a `date` element works in a table cell; a `confirm` dialog works on a card button). No new scope.
    - **Card.** A card with at most one choice uses the native `card` block when its parts fit Slack's limits: the title (plain text, up to 150 characters), the status line as the subtitle, the item as an escaped mrkdwn quote in the body (up to 200), and the choice, the desk's history note and "Waiting on someone else." in the subtext (up to 200). It holds three buttons at most: **More**, **Edit** and **Approve 1** with its confirm dialog. A card with two or more choices, or text past those limits, has the native card (no buttons) as its header, or the rich-text header of decision 56 when the text is too long, then a native `table` of the answers (#, the answer's short name in bold in its own column when any answer has one, then the wording; Slack tables have no merged cells), then one row of buttons: **More**, **Edit**, **Approve 1** … **Approve N**. The owner asked for the answers in a table on 4 December 2026, after the live preview; a live test showed a buttonless `card` block followed by a `table` and an `actions` block posts and renders.
    - **More** shows privately the actions the card has no room for, as buttons: Why it matters, View original, Hold, Skip, Escalate…. Each button names the card message (`cardTs`), so the card itself is redrawn and the receipt goes in its thread; the menu is deleted after use. Every card now uses More; the handler still reads the old ⋯ overflow, for cards posted before this change.
    - **Digest.** "N waiting for you", the summary line, then a native `table`: row number, the decision (🔴 and bold when urgent), the deadline as a local-time `date` element under the heading "Due, in your local time" ("Overdue, was …" when past), and the group. Slack doesn't allow buttons in a table, so **Open 1** to **Open N** sit under it, with action IDs `steve.card.open.N`.
    - **Dropped:** the `approval` message metadata. Slack accepted it, but nothing showed in the owner's Activity feed on the free plan.
    - **Fix found in the live preview:** Slack refused a card with two choices (`invalid_blocks`: action ID "steve.card.decide" already exists). Every control in a block needs its own action ID, so Approve 2 onwards is `steve.card.decide.N`; the handler matches the prefix. The fake Slack in the tests didn't check this; a test now does.
66. **A card carries the desk's own details.** On 4 December 2026 the owner asked for the team and the need beside the group in the waiting table, and for Steve to pass on the context the source system shows. The contract gains an optional `details` list on `CardSummary` and `Card`: `name` and `value` pairs in the desk's own words. Steve shows the first four as given and adds none, so the core still knows no subject and a desk can add a detail without a change to Steve. The risqpost queue shows each item's route and status beside its account, so the risqpost fixture sends those two.
    - **Digest.** One column per detail name, in the order first seen, three at most, after Group. A card without that detail shows "—".
    - **Card.** "Name: value · Name: value", escaped, as the first quiet line: in the native card's subtext, or a context line under the rich-text header.
    - **Fixtures.** risqpost cards carry Route and Status; invoice cards carry Team and Cost type. All values are made up.
67. **One native card per answer.** On 4 December 2026 the owner found the answers table lumped each answer's name and wording together, and Slack tables have no merged cells. A live test showed several `card` blocks post in one message. A card with two to ten answers is now the item as a native card with **More** and **Edit**, then one native card per answer: "N · short name" (or "Answer N") as the title, the escaped wording as the body, and that answer's **Approve N** with its confirm dialog. A card whose item or answers pass the native limits keeps the answers table of decision 65, with the short name and the wording in separate columns. The waiting list stays a table: it is for scanning many rows. A rendered image of the source post is a separate proposal; it needs a renderer and `files:write`, so it waits for the owner.
68. **A waiting card is an embed.** On 4 December 2026 the owner found the native cards plain and asked for something with a rich visual layer that stays interactive. A live probe in their free workspace showed message attachments with Block Kit blocks render as an embed with a colour bar, and that Slack folds a tall attachment behind "Show more". This replaces the waiting card of decisions 65 and 67; the digest keeps its table, and a settled card keeps its one line (the update sends an empty `attachments` list to clear the embed). No new scope.
    - **Above the embed,** one context line says whose move it is: "Waiting for you", "Waiting for your approval" or "Waiting on someone else", after "🔴 *Urgent* ·" when urgent. With blocks present, Slack shows this line instead of the plain-text fallback.
    - **The embed,** beside a colour bar (red when urgent, amber when it waits for a second approval, grey when someone else must act, green otherwise): who wrote the item and how long ago (`{ago}` date token), the title in bold with the item quoted under it, a two-column grid (Due in local time with a relative line, Group, then the desk's first four details), a bar of the time to decide used, from when the item came in to its deadline, and the desk's history note.
    - **The answers,** in a second attachment of the same colour, so the first stays short enough not to fold: each answer as "N · short name" in bold with its wording, and its own **Approve N** beside it with the confirm dialog; then one row: **Edit**, **Why it matters**, **View original** (https only), **Hold**, **Skip**, **Escalate…** (red). These buttons name no card message; the click's own message carries it. The private More menu stays for cards posted before this change.
    - **When the item came in.** The stand-in sets `item.at` from a fixture card's new optional `arrived_minutes_ago`. The contract already had `item.at`; without it, the byline has no time and there is no bar.
    - **Not verified until the live run:** that a click on a button inside an attachment reaches Steve with the card message's `ts`. Slack documents it, and the tests drive it through eve's parser.
