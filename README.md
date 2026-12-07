# risqpost-steve

Steve is an open-source Slack agent, built on [eve](https://eve.dev). He brings a decision to you where you already work, and you finish it there. No second tool, no lost focus.

Steve is made by risqpost, a platform that helps brands decide what, if anything, to say back when people post about them. risqpost is the first thing Steve works with. It is not the only thing he can work with.

**Status.** Steve runs in a test Slack workspace on made-up data. The six beats pass the model-free tests with a fake Slack, and each Slack feature below was clicked through live. A second desk runs the same flow. An entry for the [eve Builder Challenge](https://eve.dev/challenge).

## Purpose

- **For a person:** every move to another tool costs minutes of focus. Steve sends one message with what waits for you, and each decision is finished in the thread.
- **For a company:** every decision is made by a named person with the right role, and leaves a record.
- **For a team:** hand a decision to the right person, such as Legal, in the same thread.

Steve never decides and never posts for you. He brings the decision and files the answer.

Owner: the risqpost project owner.

## How it is built

- **Core:** the digest, the card, approve, edit with checks, hold, skip, escalate, roles and receipts. Nothing in the core knows what kind of decision it carries.
- **Desks:** a desk connects one source of decisions through a small contract (what waits, show a card, check an edit, act, approve, show what happened). A desk is a plug-in: add a folder, change nothing in the core.
- **The risqpost desk** is the first one, on made-up data. A stand-in server comes first; risqpost's own engine connects later through the same contract.
- **A second, small desk** shows that the core is general.

The source system makes every rule: who may approve, which checks an edit must pass, where an escalation goes. Steve holds none of them.

## What the first version shows

1. One message: how many cards wait for you, and how long the oldest has left.
2. A card with the item, why it matters and the drafted choices. You approve one.
3. You edit in a modal. The edit is checked before it is accepted.
4. You escalate with a reason. Another person approves later, even after a restart.
5. A person without the role is refused. A person who can't see an item gets no card for it.
6. Every decision leaves one line: who, what, when.

## In Slack

Everything Steve does in Slack uses Slack's own surfaces. Buttons and commands run with no model. A model turn starts only when you write to Steve.

- **The digest:** a table of what waits for you, due times in your own time zone, an **Open** button per card, and **📌 Pin**. Once nothing waits, Steve ticks the digest ✅.
- **The card:** an embed with the item, who wrote it, a deadline bar, the desk's details, and one **Approve** per drafted answer. **Edit** opens Steve's own form, which runs the desk's checks before anything is filed. **Hold**, **Skip** and **Escalate…** sit on the card too.
- **The Home tab** shows your queue. The **What's waiting** shortcut opens it from anywhere.
- **`/steve connect`** sets a workspace up in one step: link to the desk if needed, pick what to bring in, and Steve builds the rooms, their command centers, his HQ and the bookmarks, with one message that ticks off each piece as it lands.
- **A listening spike** opens the war room by itself: the desk flags the crisis, and Steve brings the room up with a chart of the spike in its canvas. Fire a made-up one with `node standin/spike.mjs`.
- **The content calendar** is a shared Slack List per brand (paid plans), kept in step with the desk and bookmarked in Steve's HQ. `/steve calendar` sends you the next 7 days with **Approve** and **Reschedule**; the desk decides.
- **The Home tab fits your role**: executives see each group's status and the brief, managers see the team's load, deadline risk and rooms, and everyone else sees what is due soon. With Work Objects on, a card link opens a side panel with the full card, its history and an editable wording, as the desk shows it to you.
- **`/steve`** shows your queue to you alone. `/steve time 15:00 UTC` shows a time to everyone in their own zone. `/steve log` makes a read-only canvas of the last 7 days of decisions. `/steve brief` makes your brief. `/steve bookmark` adds Steve to a channel's bookmarks.
- **How it landed:** some minutes after an approved answer goes out, the desk reports reach, engagement and sentiment, and Steve posts "📈 How it landed" in the card's thread for whoever decided and followed it. The brief and each command center show the same.
- **Link previews:** paste a card's link and Steve unfurls it. Your own DM shows the card; a channel shows only that a decision is waiting.
- **Channel-first:** in a channel Steve answers with counts only. Cards go to each person's DM.
- **Rooms:** `/steve rooms` lists the desk's rooms; a room manager sets them up as private channels. A card shows whole in a room only if everyone there may see it, and nobody decides in a room: **Open in my DM**.
- **Command center:** each room's channel canvas, kept current: 🟢 calm, 🟠 busy or 🔴 hot, the waiting cards with who has each and when it is due, today's escalations as a checklist, and the last 24 hours. Each room's topic line says the same in one line ("🔴 3 urgent · oldest 42m").
- **War room:** when the desk flags a crisis, or a manager types `/steve warroom [group]`, Steve opens a dated private channel with the desk's responders and an executive, puts the crisis cards in, and keeps an incident canvas with roles and a timeline. The topic counts the time live. **Stand down** turns the canvas into an incident review and archives the channel.
- **Executive brief:** every weekday morning (the whole week on Monday), each executive the desk names gets a DM with the numbers and a canvas only they can open: a short narrative, who carried the load, risks caught, and what waits on them. `/steve brief` makes one for you.
- **Steve's HQ:** `/steve hub` makes `#steve-hq`, a lobby whose canvas lists every room with its live status, and **Request to join** for each; the desk decides. Every room gets the same bookmarks, and a person who joins a room gets a welcome DM.

## Rules

- **People decide.** Every write is an approval answered by a person.
- **Attribution, not impersonation.** Steve has his own credential and never holds a person's token. Each request names the person who acted, from Slack's signed request.
- **Least privilege.** Steve reads only messages sent to him. He does not read channels wholesale.
- **Made-up data only** in this repository. No real account, person or company.
- **No secrets** in this repository.

## Run and check

Needs Node 24 or newer and pnpm.

```sh
pnpm install
EVE_TELEMETRY_DISABLED=1 pnpm run check
```

`check` validates the project and generated desk types, type-checks the code, runs the model-free tests, runs `eve info` and builds the agent. Local conversation turns use the owner's ChatGPT subscription through eve's `chatgpt()` model and Codex sign-in. Follow the [live run guide](docs/run-live.md) for the local stand-in and agent commands.

Set `EVE_TELEMETRY_DISABLED=1` for eve commands to disable CLI usage telemetry.

## Where things are

| Path | What it is |
|---|---|
| `docs/architecture.md` | The design: the parts, the rules, the two lanes, the stand-in's behaviour |
| `contract/desk.openapi.json` | The desk contract: the operations between Steve and any source of decisions, most of them optional |
| `agent/` | Steve, as an eve agent |
| `desks/` | Made-up data for each desk |
| `docs/plan/` | The build plan, one brief per package |
| `docs/features.md` | Every feature: what you see, how it works, which eve pieces carry it, live status |
| `docs/decisions.md` | Dated decisions |

## Licence

Apache-2.0 (`LICENSE`). All data in this repository is made up.
