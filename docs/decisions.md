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
