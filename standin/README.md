# Stand-in desk

From the repository root, set `DESK_TOKEN` in the process environment and use
the same value in the caller's environment. Start the server with Node 24 or newer.

```sh
node standin/server.ts
```

The server listens on `127.0.0.1:8787`. Set `STANDIN_PORT` to change the port.
It loads the fixture at `desks/risqpost/fixtures/desk.json` by default.
Set `STANDIN_FIXTURE` to serve a different fixture. Relative paths resolve from
the working directory.

## Actor map

Create `standin/actors.local.json`, which Git ignores. Keys are the actor IDs
sent in `X-Desk-Actor`. Values are person IDs from the fixture. These example
IDs are made up.

```json
{
  "slack:TDEMO:UREVIEW": "p-reviewer",
  "slack:TDEMO:UAPPROVE": "p-approver"
}
```

The server reads the map on each authenticated request. Changing an entry lets
the next request act as the newly mapped fixture person while preserving card
state. A missing map leaves everyone unmapped. Digests use the first actor
listed for each mapped person with waiting cards.

Card changes and receipts are held in memory. Restarting the desk resets them
to the fixture. Restarting the caller preserves them as long as the desk stays
running. Receipt times are in UTC.

## In-process tests

Import `createStandin({ fixture, actors, token, now })` from `server.ts`.
Pass the parsed fixture, an actor map, a test credential, and optionally a
clock function returning milliseconds since the Unix epoch. Call
`handle(request)` with a standard `Request` to get a `Response`. For callers
using HTTP, `await listen(port)` returns the base URL and
`await close()` stops the listener. Use port `0` for an available port.

```sh
node --test tests/standin/
```

## Filming the demo

`desks/risqpost/fixtures/demo.json` is the first desk plus an overdue card
(c-105) and an at-risk card (c-106), so the command center shows a 🔴, a 🟠
and 🟢 rows at once. Set `STANDIN_FIXTURE=desks/risqpost/fixtures/demo.json`
to serve it, locally or on the hosted desk.

Due times count from when the desk starts. To start over right before a take,
with every card waiting again and due times counted from now:

```sh
DESK_URL=... DESK_TOKEN=... node standin/reset.mjs
```

Role switches made with `standin/as.mjs` survive a reset.
