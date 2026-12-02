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
