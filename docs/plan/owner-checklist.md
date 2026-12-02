# Owner checklist

What only the project owner can do. Nothing in the build waits on these until the live run, except the model choice.

| # | What | Needed by | Notes |
|---|---|---|---|
| 1 | Choose the model | Before P06's evals | `agent/agent.ts` has eve's default. Change one line, or use eve's `/model` |
| 2 | A model credential | The live run | Set it up yourself with eve's `/login`, or put the provider's key in `.env.local`. No agent handles it |
| 3 | A Slack app in your workspace | The live run | Create it from `slack/manifest.json` (P07 writes it). Put the bot token and signing secret in `.env.local` yourself |
| 4 | A public URL for Slack | The live run | A tunnel to `eve dev`, or a deployment. `docs/run-live.md` (P07) gives the steps |
| 5 | Your Slack actor for the demo | The live run | Set `STEVE_DEMO_ACTOR` in `.env.local`. `standin/as.mjs` then lets you play each role |
| 6 | Run the evals | After P06 | They call a model, so they are not in the automatic check |
| 7 | The live run: six beats in Slack | After P08 | The only proof that counts for the demo |
| 8 | The public repository | Before the video | Create it, add the remote and push. Check the history first for anything private |
| 9 | Turn off eve's command-line telemetry | Any time | `pnpm exec eve telemetry disable`, once on this machine |
| 10 | The video, the post on X and the submission | By 10 December | The challenge closes on 11 December 2026; no time zone is stated |

## Not decided yet

- Where Steve runs for the video: on your machine with a tunnel, or deployed. On your machine is simpler, and the stand-in can stay on the same machine.
- eve sends traces to Vercel Agent Runs by default in preview and production. For made-up data this is harmless. Decide before any real data.
