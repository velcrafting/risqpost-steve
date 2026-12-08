# Steve: the feature card

What Steve does, what it means for the person using him, how it works, and which parts of eve carry it. Written for four readers at once: people who know Slack and people who don't, people who know eve and people who don't. Every feature was checked live in a test Slack workspace on made-up data on 7 December 2026, unless its status says otherwise.

Steve is an entry for the [eve Builder Challenge](https://eve.dev/challenge), which closes 11 December 2026.

## The idea in one minute

Work that needs a human decision usually lives in another tool: a review queue, an approval screen, a dashboard. Each trip there costs focus, and decisions wait while nobody looks.

Steve brings the decision to where people already talk. He sends one message with what waits for you. You open a card, read why it is there, and approve, edit, hold, skip or escalate it with a button. The system the decision came from (Steve calls it **the desk**) checks the answer and keeps the record. Steve never decides and never posts for you.

The first desk is risqpost, which helps a company decide what, if anything, to say back when people post about it. A second, small desk runs the same flow to show the core knows nothing about what a decision is about.

## Two short glossaries

**If you don't use Slack.** Slack is a work chat app. A *channel* is a group chat (`#name`); a *DM* is a one-to-one chat. A *thread* is a reply chain under one message. A *canvas* is a shared document pinned to a channel. A *List* is a shared table. The *Home tab* is an app's own page inside Slack. A *slash command* is a typed command such as `/steve log`. An *unfurl* is the preview Slack shows under a pasted link. A *shortcut* is an action in Slack's menu. A *bookmark* is a link pinned to the top of a channel.

**If you don't know eve.** eve is Vercel's framework for agents that last: an agent is a folder of files (`agent/`), and eve turns them into a running service. The pieces Steve uses:

| eve piece | What it is | What Steve uses it for |
|---|---|---|
| `defineAgent` | The agent's settings: model, tools on or off | Steve turns off eve's shell, file and web tools (`defaultTools: false`). He holds the desk and nothing else. |
| `slackChannel` | eve's Slack connection, with hooks for each kind of Slack input | All of Steve's Slack work: `onEvent`, `onInteraction`, `onView`, `onSlashCommand`, `onShortcut` |
| Sessions | A durable conversation with memory that survives restarts | Each DM or thread with Steve is one session |
| `defineOpenAPIConnection` | Turns an OpenAPI contract into tools the model can call | The desk contract becomes `desk__getCard`, `desk__decideCard` and so on |
| Connection `approval` | A tool call waits for a person's yes | Every write the model proposes waits for the person's approval |
| `providedArguments` | Arguments the model may not choose | The acting person comes from Slack's signed request; the model never sets it |
| `defineTool` and `askQuestion` | Custom tools | Read the thread a person has open; ask a person a question |
| `defineSchedule` | Timed jobs | Digests, nudges, the morning brief, the 15-minute rooms pulse |
| Custom channel routes | Plain HTTP routes inside the agent | `desk` (the hosted stand-in desk) and `desk-events` (signed webhooks from the desk) |
| `experimental.subscriptions.emit` | Wake sessions that subscribed to an event | "Watch this card": a change on the desk wakes the threads that follow it |
| `waitUntil` | Finish work after the HTTP reply | Results, spikes and redraws run after Slack has its answer |
| Models | `eve/models/anthropic` hosted, `chatgpt()` from `eve/models/openai` locally | Only for conversation turns and the brief's narrative |
| Evals | Model-quality checks | `evals/` checks conversation turns against expected behavior |

**The design choice that matters for the Challenge:** buttons, commands, schedules and canvases run with **no model at all**. A model turn starts only when a person writes to Steve. That makes every click fast, cheap and repeatable, and it keeps the decision with a person. eve gives both lanes in one agent: the deterministic Slack hooks and the durable, tool-using model session.

## The rules every feature keeps

- **People decide.** Every write is a person's approval. Steve brings the decision and files the answer.
- **Attribution, not impersonation.** Steve has his own credential and never holds a person's token. Each request to the desk names the person who acted, taken from Slack's signed request.
- **The desk makes the rules.** Who may approve, which checks an edit must pass, where an escalation goes: all of it lives in the source system. Steve holds none of it.
- **Channel-first privacy.** In a shared space Steve shows counts and links. A card shows in full only to people the desk lets see it.
- **Least privilege.** Steve reads only messages sent to him, and the threads a person asks him to read.

## Features

Each card gives: what you see, what it means for you, how it works, and the eve pieces it uses.

### 1. The digest

- **You see:** one DM with a table of what waits for you, due times in your own time zone, an **Open** button per card and **📌 Pin**. When nothing waits, Steve ticks it ✅.
- **For you:** one look tells you how much is waiting and how long the oldest has. No dashboard to check.
- **How it works:** a schedule asks the desk who has cards waiting, then sends each person a digest. Pin pins it in your DM.
- **eve:** `defineSchedule` (digest, three times a weekday), `slackChannel.onInteraction` (Open, Pin).

### 2. The card, and deciding on it

- **You see:** the item, who wrote it, a deadline bar, why it is here, and one **Approve** per drafted answer. **Edit**, **Hold**, **Skip** and **Escalate…** sit beside them. After a decision the card turns into a receipt with **Undo**.
- **For you:** the whole decision in one place. Two clicks for the usual case.
- **How it works:** the card is drawn from the desk's `getCard`. Each button calls the desk as you. The desk refuses what your role does not allow, and Steve shows its reason in its words. A card that needs a second approval goes to the approver, who can **Approve** or **Decline** with a reason.
- **eve:** `slackChannel.onInteraction` for every button. No model.

### 3. Edit with checks

- **You see:** **Edit** opens a form with the drafted wording. If the desk's checks fail (for example, the wording makes a promise), the form shows why and files nothing.
- **For you:** you can fix the words yourself, and you can't send what breaks a rule.
- **How it works:** the desk runs `checkEdit` first, then `decideCard`. The checks belong to the desk.
- **eve:** `slackChannel.onView` for the form, which may answer with field errors.

### 4. Hold, skip, escalate, decline: always with a reason

- **You see:** a short form for the reason. An escalation goes to the next person the desk names, in the same thread.
- **For you:** you can hand a decision on, and the next person sees why.
- **eve:** `onInteraction` opens the form, `onView` files it.

### 5. Claims and Watch

- **You see:** "You're on it" when you open a card, so others see it is taken. **Watch** tells you in the card's thread when the card changes.
- **For you:** no double work, and no checking back.
- **How it works:** the desk sends a signed `card.changed` webhook. Steve verifies the signature and wakes each thread that watches that card. Every message showing the card is redrawn.
- **eve:** custom route `desk-events`, `experimental.subscriptions.emit`, `waitUntil`, sessions (each watching thread).

### 6. How it landed

- **You see:** a few minutes after an approved reply goes out, "📈 How it landed" in the card's thread: reach, engagement, sentiment.
- **For you:** the loop closes. You learn whether the decision worked.
- **How it works:** the desk reports results as an event; Steve posts them for whoever decided and watched. The brief and the command centers show the same.
- **eve:** `desk-events` route, `waitUntil`.

### 7. The Home tab, by role

- **You see:** your queue first. Below it: an **executive** sees each group's status, each space's schedule and **Get today's brief**; a **manager** sees the team's load, deadline risk and rooms; **anyone else** sees what is due soon and what they have going out.
- **For you:** the right summary for your job, in the place Slack gives every app.
- **How it works:** the role comes from the desk's own lists, so Steve keeps none. Every button on the Home tab is a link, because Slack sends Home-tab clicks where eve does not pass them on.
- **eve:** `slackChannel.onEvent` (`app_home_opened`).

### 8. The What's waiting shortcut

- **You see:** a menu action that opens your queue from anywhere in Slack.
- **eve:** `slackChannel.onShortcut`.

### 9. `/steve` commands

- **You see:** `/steve` shows your queue to you alone. `/steve time 15:00 UTC` shows a time to everyone in their own zone. `/steve log` makes a canvas of your last 7 days of decisions. `/steve brief` makes your brief. `/steve bookmark` adds Steve to a channel's bookmarks. `/steve rooms`, `/steve hub`, `/steve connect`, `/steve warroom`, `/steve calendar` are below.
- **For you:** everything without leaving the message box. Replies are private unless they are meant for the channel.
- **eve:** `slackChannel.onSlashCommand`. No model.

### 10. Link previews and channel-first

- **You see:** paste a card's link and Steve previews it. In your own DM the preview shows the card; in a channel it shows only that a decision is waiting. In a channel, Steve answers with counts; cards go to each person's DM.
- **For you:** you can point people at a decision without showing it to the wrong people.
- **eve:** `slackChannel.onEvent` (`link_shared`).

### 11. Work Objects

- **You see:** a card link opens Slack's side panel with the full card, its history and an editable wording, as the desk shows it to you. Saving the wording is your decision.
- **For you:** read and decide without opening anything else.
- **How it works:** the unfurl carries the card as a Slack task entity. Opening it asks Steve; Steve asks the desk as you. A person the desk doesn't show the card to sees "Not yours to see". A saved edit goes through the desk's checks.
- **eve:** `onEvent` (`entity_details_requested`), `onView` (the side panel's save).

### 12. Talk to Steve

- **You see:** write to Steve in a DM or the assistant panel: "what's waiting?", "explain c-101", "draft a reply to this thread". He answers, and any write he proposes shows as an approval you click.
- **For you:** plain language for anything the buttons don't cover.
- **How it works:** a durable model session with the desk as its only tools. The model never chooses who it acts for, never sees the idempotency key, and every write waits for you. Drafting from a thread reads that thread only, only if you are in it, and files a draft for a person to approve. A person the desk doesn't know yet gets a one-step link.
- **eve:** sessions, `defineOpenAPIConnection` with `approval` and `providedArguments`, `defineTool` (`read_conversation`), `askQuestion`, the model, evals.

### 13. Connect, rooms and the HQ

- **You see:** `/steve connect` sets a workspace up in one step: rooms as private channels, their command centers, `#steve-hq` and the bookmarks, with one message that ticks off each piece. The HQ canvas lists every room with its live status and **Request to join**; the desk decides. A new member gets a welcome DM.
- **For you:** a team space for each kind of decision, without setup work.
- **How it works:** the rooms and who may join come from the desk. A card shows whole in a room only if everyone there may see it; nobody decides in a room (**Open in my DM**).
- **eve:** `onSlashCommand`, `onInteraction`, `defineSchedule` (the rooms pulse).

### 14. Command centers

- **You see:** each room's canvas: 🟢 calm, 🟠 busy or 🔴 hot, the waiting cards with who has each and when, today's escalations, the last 24 hours and how decisions landed. The channel topic says the same in one line.
- **For you:** a manager reads a room's state in five seconds.
- **How it works:** redrawn by the pulse every 15 minutes on weekdays.
- **eve:** `defineSchedule`.

### 15. War room, spikes and stand-down

- **You see:** when the desk flags a crisis, or a manager types `/steve warroom`, a dated private channel opens with the responders and an executive, the crisis cards, and an incident canvas with roles and a timeline. A **listening spike** (a sudden jump in mentions) opens it by itself, with a chart of the spike. **Stand down** turns the canvas into an incident review and archives the channel. A new spike later the same day opens a fresh room (`-2`).
- **For you:** the right people in one room within a minute, and a written review afterwards.
- **How it works:** the desk sends a signed `listening.spike` event; Steve opens the room after answering the webhook.
- **eve:** `desk-events` route, `waitUntil`, `onSlashCommand`, `onInteraction`, `defineSchedule`.

### 16. The executive brief

- **You see:** each weekday morning (the whole week on Monday) a DM and a canvas only you can open: a short narrative, who carried the load, risks caught, what waits on you and how decisions landed.
- **For you:** the team's week in one read, without asking anyone.
- **How it works:** numbers come from the desk's receipts. Only numbers and names reach the model for the narrative, never card text; if the model is off or fails, a template writes it.
- **eve:** `defineSchedule`, the model (narrative only).

### 17. The content calendar

- **You see:** a shared Slack List per space with what is scheduled, bookmarked in the HQ. `/steve calendar` sends you the next 7 days with **Approve** and **Reschedule**.
- **For you:** the plan in a table everyone can read, with decisions still going through the desk.
- **eve:** `onSlashCommand`, `onInteraction`, `onView`, `defineSchedule`.

### 18. The hosted stand-in desk

- **For the Challenge:** the made-up desk runs inside the same eve deployment, at its own route, so the demo needs one URL. It signs its webhooks the way a real desk would.
- **eve:** custom route `desk`.

## Status after the live audit (7 December 2026)

✅ seen working live · ⚠ works, with a gap noted · ⏳ built and tested, waiting for a deploy or a setting · — not testable in the test workspace

| Feature | Status | Note |
|---|---|---|
| Digest, Open, 📌 Pin | ✅ | |
| Digest ✅ tick | — | Needs a moment with nothing waiting; covered by tests |
| Card: Approve, Edit, Hold, Skip, Escalate, Undo | ✅ | |
| Second approval, Decline with reasons | ✅ | |
| Claims ("You're on it"), Watch | ✅ | |
| How it landed | ✅ | |
| Live redraw of cards | ✅ | Your private `/steve` list is not redrawn, by design |
| Home tab: member, manager, executive | ✅ | Manager names teammates by name. The executive view says "war room stood down today" (seen live after decision 97) |
| What's waiting shortcut | ✅ | |
| `/steve`, `/steve time`, `/steve log`, `/steve steve` | ✅ | One time per log line (decision 96, seen live) |
| `/steve bookmark` | — | Not run in this audit; covered by tests |
| Link previews | ✅ | Seen live again. A card the desk hides from the person logs `not_found` and shows no preview, by design (decision 97) |
| Channel-first | ✅ | |
| Talk to Steve (reading a card, feedback buttons) | ✅ | |
| Assistant panel, drafting from a thread | ✅ | Seen live in the developer sandbox: draft, card, approved reply in the thread. The approval reads as the reply and authors are named once decision 98 is deployed |
| Link step for an unknown person | — | Needs a person the desk does not know; covered by tests |
| Connect, rooms, HQ, welcome | ✅ | |
| Command centers | ✅ | Seen live after decision 98: redrawn about 10 seconds after a decision made in Steve, a topic line only when the level changed (hot to calm), and "5 Dec 01:28 UTC" for a due time on another day |
| War room, spike | ⏳ | Opened `-3` live. Its topic still showed a line at each refresh, since Slack keeps it with shortcodes; decision 99 fixes the comparison |
| Spike reopens a stood-down room | ✅ | Opened `-2` live |
| Executive brief | ⏳ | Headline and due days seen live; the paragraph says the median in days once decision 97 is deployed |
| Content calendar | ✅ | Dates look ahead. Both Lists open view-only from the HQ bookmarks (seen live after decision 97) |
| Work Objects | ⏳ | On since the 7 December deploy. Slack refused the reference type `steve.card`, so no preview showed; decision 99 fixes it (Slack accepts the new type in a replay). The side panel and edits wait for that deploy |

**The numbers.** eve 1.9.0. Desk contract 0.16.0. 259 tests: 258 pass, 1 to do. `pnpm run check` validates the project, the generated desk types, types, tests, `eve info` and `eve build`.
