# risqpost-steve

Mission: maintain the purpose described in README.md.
Priorities: preserve user data, keep changes small, verify observable behavior.
Read README.md, REPO_PROFILE.json and docs/decisions.md before structural changes.
Use commands in REPO_PROFILE.json; no package manager is selected.
Keep implementation in src/ and document boundaries before adding integrations.
Keep secrets, private receipts, raw work history and generated artifacts out of public metadata.
Run applicable checks and report changed files, results and skipped checks.

## Project rules

- This repository becomes public. Write nothing here that must stay private: no client or company name other than risqpost, no real account, person or handle, no internal plan.
- All data is made up.
- Before writing eve code, read the documents bundled with the installed package (`node_modules/eve/docs/`, starting with its README).
- The core knows nothing about a desk's subject. A rule that belongs to a source system (roles, checks, routing) stays in that system.
- Steve never holds a person's token and never acts without a person's approval.
- Ask only for the Slack scopes the README's rules allow. Record any new scope in `docs/decisions.md` first.

## Where to start

- The design is fixed in `docs/architecture.md`. Read it before any change. Implement inside it; do not redesign it.
- The work is planned in `docs/plan/README.md`, one brief per package. A builder reads the plan's README and its own brief.
- The steward (Claude Opus) runs the plan from `docs/plan/steward.md`.
- The check is `pnpm run check`. It must pass before any hand-off.
- Run eve commands with `EVE_TELEMETRY_DISABLED=1`.
