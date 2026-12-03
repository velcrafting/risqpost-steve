# Integration evidence

This record covers the pinned eve 1.6.1 package and the two made-up desks.
**Shown** means a local test or a bundled document supports the claim.
**Not shown** marks evidence the available sources do not establish.
**Open** marks checks for the owner's [live Slack run](run-live.md).

## Attribution and tools

- **Shown** — The [six-beat test](../tests/e2e/six-beats.test.ts) sends signed Slack actions to the production channel. A wrong signature gets HTTP 401 and leaves Slack calls and desk writes unchanged. Valid decisions and escalations carry the signed clicker's workspace and member IDs in `X-Desk-Actor`. Edit starts one turn at the card's thread root with the signed clicker's eve principal.
- **Shown** — The [connection test](../tests/conversation/desk.test.mjs) checks that eve fills attribution from the current session and idempotency from the tool call ID. It rejects a service or missing caller and checks the approval policy for both write tools. The [desk client](../agent/lib/desk-client.ts), [desk connection](../agent/connections/desk.ts), and [Slack channel](../agent/channels/slack.ts) use a desk service credential and Slack bot credentials. They use Slack member IDs for attribution and hold no member's Slack token. The local model login is a separate credential path.
- **Shown** — [The tool guard](../tests/conversation/tools.test.mjs) checks `eve info --json` for readiness, zero errors, and the question tool. It checks that the desk is the sole connection. The [connection test](../tests/conversation/desk.test.mjs) checks its six per-person operations. [The agent settings](../agent/agent.ts) disable eve's built-in tools.
- **Open** — Attribution, viewport rendering, thread delivery, and requester-only approvals in an installed Slack app. See [the live walkthrough](run-live.md).

## eve release, terms, retention and support

| Item | Status | Evidence |
| --- | --- | --- |
| Package release | **Shown** | The bundled [package metadata](../node_modules/eve/package.json) and [README](../node_modules/eve/README.md#release-notes) identify the published npm package and installed version, 1.6.1. The bundled [Agent Runs guide](../node_modules/eve/docs/guides/instrumentation/agent-runs.mdx) labels that hosted feature Beta. |
| Framework release commitments | **Not shown** | The package metadata and README give no framework-wide release phase, stability commitment, or maintenance schedule. |
| Framework terms | **Shown** | The framework is Apache-2.0, with the warranty and liability provisions in sections 7 and 8. The bundled docs assign safeguard configuration to the deployer. [Licence](../node_modules/eve/LICENSE) · [Responsible use](../node_modules/eve/docs/responsible-use.md) |
| Connected service and model terms | **Not shown** | The docs point to applicable provider and routing terms and link to a privacy notice for CLI telemetry. The bundled files provide no ChatGPT subscription retention commitment, Slack service terms, or hosted processing agreement. [Model configuration](../node_modules/eve/docs/agent-config.md#set-the-model) · [CLI telemetry](../node_modules/eve/docs/reference/telemetry.md) |
| Documented retention | **Shown** | Local traces default to seven days and a 512 MB pruning budget, with the newest 20 kept and additional exceptions for active and recent traces. Agent Runs documents 30-day retention during Beta. Workflow storage has its own retention policy, described below. [CLI trace retention](../node_modules/eve/docs/reference/cli/index.md#retention) · [Agent Runs](../node_modules/eve/docs/guides/instrumentation/agent-runs.mdx) |
| Support | **Shown** | The metadata lists an issue tracker. The Agent Runs guide says to contact a Vercel representative if its tab is unavailable. [Package metadata](../node_modules/eve/package.json) · [Agent Runs](../node_modules/eve/docs/guides/instrumentation/agent-runs.mdx) |
| Support guarantees | **Not shown** | The bundled files give no response-time commitment or support agreement. |

## Hosting

- **Shown** — The gate builds the local Node output. eve documents local development, Vercel deployment, and self-hosting with `eve build` and `eve start` on a Node server or container. Self-hosting needs persistent Workflow storage, route authentication, and a proxy for the eve and Workflow routes. [Deployment targets](../node_modules/eve/docs/guides/deployment/index.md) · [Self-hosting](../node_modules/eve/docs/guides/deployment/self-hosting/index.md)
- **Shown** — This project uses the owner's ChatGPT subscription through `chatgpt()` for local `eve dev`. eve deploy rejects that model. [Decision 29](decisions.md#2026-12-02-model-owner) records the model change required before deployment. [Bundled model reference](../node_modules/eve/docs/reference/typescript-api.md#chatgpt-subscription-models)
- **Not shown** — A running self-hosted or Vercel deployment of Steve.
- **Open** — The owner starts local `eve dev` and exposes only the signed Slack webhook via HTTPS. [Live setup](run-live.md)

## Data paths and controls

| Path | What moves or stays | Control |
| --- | --- | --- |
| **Shown** — Desk | The digest asks the desk for waiting counts and per-person summaries. Button actions and conversation tools send the app bearer credential, actor on per-person calls, and the operation input. Writes also send an idempotency key. Cards, checks and receipts return from the desk. The stand-in keeps its data in memory. | The live run guide keeps the stand-in on loopback. Stop the digest and agent to stop requests and stop the stand-in to end its in-memory run. [Desk client](../agent/lib/desk-client.ts) · [Desk tools](../agent/connections/desk.ts) · [Stand-in](../standin/README.md) |
| **Shown** — Slack configuration; **open** — Slack delivery | The signed webhook accepts clicks, DMs and mentions; the live tunnel and proxy forward the request. With the bot credential, the app opens DMs and sends digests, cards, redrawn messages, refusals, questions, approvals, conversation replies and receipt lines. Slack receives destination IDs and the content needed for those messages. | Stop Steve and the digest sender, and remove the Slack webhook route or stop the tunnel to end delivery. [Manifest](../slack/manifest.json) · [Live setup and shutdown](run-live.md) · [eve Slack setup](../node_modules/eve/docs/channels/slack/index.mdx#set-up) |
| **Shown** — Model configuration | Conversation turns can send instructions, conversation text, applicable tool schemas and desk tool results as context to the selected model. Under decision 29, `chatgpt()` uses the owner's subscription via Codex app-server when Codex is installed. Codex owns credential storage and refresh. The digest and ordinary card clicks make no model turn. Edit starts a conversation turn. | Stop local `eve dev` and leave evals off to stop model traffic from this project. The bundled model docs describe changing the selected model and sign-in. [Agent settings](../agent/agent.ts) · [Model reference](../node_modules/eve/docs/reference/typescript-api.md#chatgpt-subscription-models) · [Context control](../node_modules/eve/docs/concepts/context-control.md) |
| **Shown** — Local traces and logs, by documentation | `eve dev` records traces under `.eve/traces/` by default. They can include prompts, responses and tool inputs and outputs. Interactive dev also records private diagnostic logs under `.eve/logs/`. | Set `EVE_TRACES=off` to stop trace writes and pruning, or use `disableInstrumentation()` in `agent/instrumentation/local.ts`. `EVE_TRACES_CONTENT=off` omits local span content. Stop dev to stop its diagnostic log. [CLI reference](../node_modules/eve/docs/reference/cli/index.md#retention) · [Local traces](../node_modules/eve/docs/guides/instrumentation/otel.mdx#local-traces) |
| **Shown** — Agent Runs and external tracing, by documentation | Vercel preview and production export to Agent Runs by default when traced. Spans can include turn and tool metadata and content allowed by the trace policy. Self-hosted OpenTelemetry exports require a configured destination. | Use `--no-trace-sampling` to skip creating the default Vercel sampling rule, or set a matching existing rule to 0%. To turn off Agent Runs export, default-export `disableInstrumentation()` from `agent/instrumentation/agent-runs.ts`. Omit third-party exporter configuration to avoid those exports. [Agent Runs](../node_modules/eve/docs/guides/instrumentation/agent-runs.mdx) · [OpenTelemetry](../node_modules/eve/docs/guides/instrumentation/otel.mdx) |
| **Shown** — Workflow data, by documentation | The configured Workflow world stores session inputs, outputs, event history and streams. Development uses the world's default retention. By default, private and unknown-audience sessions outside development request deletion at run end. | `experimental.workflow.retention: 0` requests end-of-run deletion, separately from trace and log retention. The host owns storage and backups. [Run data retention](../node_modules/eve/docs/agent-config.md#run-data-retention) · [Workflow worlds](../node_modules/eve/docs/guides/deployment/workflow-worlds.md) |
| **Shown** — CLI usage telemetry, by documentation and gate configuration | When enabled, eve sends version, platform, command and outcome, setup timing and identifiers to Vercel. The docs exclude prompts, arguments, headers and environment values from this path. | Decision 9 sets `EVE_TELEMETRY_DISABLED=1` for project commands. `eve telemetry disable` saves a machine preference. [Decision 9](decisions.md#2026-12-02) · [Telemetry reference](../node_modules/eve/docs/reference/telemetry.md) |

**Not shown** — Provider-side model or Slack retention, observed trace export
or deletion, and live network data capture. The controls above are documented
behavior. The integration tests use in-process transports and do not send
traffic to these services.

## Slack access

- **Shown** — The [manifest test](../tests/desks/live-setup.test.mjs) checks exactly `app_mentions:read`, `chat:write`, `im:history`, and `im:write`, the `app_mention` and `message.im` events, interactivity, and a writable Messages tab. The [bundled eve self-managed setup](../node_modules/eve/docs/channels/slack/index.mdx#set-up) also lists `channels:history`, `groups:history`, `mpim:history`, `files:read`, and `files:write` for wider message and file support.
- **Open** — Install that manifest, verify both request URLs and exercise the installed app with those four scopes. Live rendering of escaped text in a plain-text block and opening the question modal from an ephemeral message are also open. [Live walkthrough](run-live.md) · [Decisions 28 and 45](decisions.md)

## The six beats

The named cases are in [six-beats.test.ts](../tests/e2e/six-beats.test.ts).
They use the production Slack webhook with a fixed clock, an in-process desk,
and fake Slack API responses.

| Beat | Fixture evidence | Live Slack |
| --- | --- | --- |
| 1. Digest | **Shown** — `six beats on risqpost` and `digest, choice, restart and receipts on invoices` each check one DM to the first recipient with three waiting, one urgent and the fixture deadline. | **Open** |
| 2. Drafted choice | **Shown** — Both cases open the card from the digest, check the item, reason and draft, and click choice `a`. The desk records that choice and forwards it for second approval under both fixtures' rules. | **Open** |
| 3. Edit and check | **Shown** — `six beats on risqpost` verifies one Edit hand-off to the thread as the clicker. The desk client then stands in for the approved tool call. A failing text returns `checks_failed` with no receipt or version change. A passing text records one receipt and forwards the exact edited wording. **Not shown** — Model execution or Slack posting of the edit receipt in this test. | **Open** |
| 4. Escalate and resume | **Shown** — Both cases select a reason, recreate the Slack channel with the same desk, then open and decide as the new assignee. Legal's decision awaits second approval in the first fixture. The finance lead completes the decision in the second. | **Open** |
| 5. Refusal and visibility | **Shown** — `six beats on risqpost` checks a private role refusal, an unavailable notice with no hidden-card content, and unchanged desk activity for both refusals. | **Open** |
| 6. Receipt line | **Shown** — Both cases check each accepted button write's actor, action, time and single matching Slack thread line. The edit stand-in checks the single desk receipt and exact summary. **Not shown** — The edit receipt rendered in Slack. | **Open** |

**Shown** — Decision 37's two trade-offs occur in the risqpost journey.
An unavailable card replaces the whole clicked digest, including the other
Open button. A replayed signed action sends the same Slack thread line again
while the desk retains one receipt. [Decision 37](decisions.md#2026-12-03-steward-rulings-on-wave-2)

**Shown** — The steward recorded 4 of 4 conversation evals passing on the
second owner-approved run, with 33 of 33 gates. P08 relies on that recorded
result. [Decision 48](decisions.md#2026-12-03-steward-rulings-on-wave-3)

**Shown** — The [repository guards](../tests/e2e/repository.test.mjs) check
non-ignored source for known credential shapes and subject wording outside the
documented exceptions. They report one expected failure for two descriptions in
the fixed desk contract. [P08 decisions](decisions.md#2026-12-03-p08-integration)
