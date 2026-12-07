/**
 * The stand-in desk, hosted inside Steve's own deployment (decision 74).
 *
 * Locally the stand-in runs as its own process (`standin/server.ts`). On a
 * host that sleeps between requests, a separate process would lose every
 * decision, so this channel serves the same stand-in under
 * `/eve/v1/desk/...` and keeps its replay log in a private Vercel Blob. It is
 * off unless `STEVE_HOST_STANDIN=1`; then set `DESK_URL` to
 * `https://<host>/eve/v1/desk` and `STANDIN_PUBLIC_URL` to `https://<host>/eve/v1/`.
 *
 * The stand-in checks the desk service credential on every route except a
 * card's public page, which shows nothing from the card.
 */
import { defineChannel } from "eve/channels";
import type { RouteDefinition } from "eve/channels";
import firstDesk from "../../desks/risqpost/fixtures/desk.json" with { type: "json" };
import secondDesk from "../../desks/invoices/fixtures/desk.json" with { type: "json" };
// Decision 101: the first desk plus an overdue and an at-risk card, for filming the demo.
import demoDesk from "../../desks/risqpost/fixtures/demo.json" with { type: "json" };
import { createStandin, RESET_PATH, resultsMinutes, ROLE_PATH, SPIKE_PATH, standinEvents } from "../../standin/server.ts";
import { blobStore } from "../../standin/store.ts";
import type { ActorMap, Fixture } from "../../standin/desk.ts";

export const DESK_ROUTE = "/eve/v1/desk";
const PAGE_BASE = "/eve/v1";

/** Fixtures by their repository path, as `STANDIN_FIXTURE` names them locally. */
const FIXTURES: Record<string, unknown> = {
  "desks/risqpost/fixtures/desk.json": firstDesk,
  "desks/invoices/fixtures/desk.json": secondDesk,
  "desks/risqpost/fixtures/demo.json": demoDesk,
};

export function hostedActors(source = process.env.STANDIN_ACTORS): ActorMap {
  if (!source?.trim()) return {};
  const actors: unknown = JSON.parse(source);
  if (!actors || typeof actors !== "object" || Array.isArray(actors) ||
      Object.values(actors).some((id) => typeof id !== "string")) {
    throw new Error("Set STANDIN_ACTORS to a JSON object from actor ids to fixture person ids.");
  }
  return actors as ActorMap;
}

let standin: ReturnType<typeof createStandin> | undefined;

function hosted() {
  if (!standin) {
    const fixture = FIXTURES[process.env.STANDIN_FIXTURE || "desks/risqpost/fixtures/desk.json"];
    if (!fixture) throw new Error("STANDIN_FIXTURE names no bundled fixture.");
    standin = createStandin({
      fixture: fixture as Fixture,
      actors: hostedActors(),
      token: process.env.DESK_TOKEN ?? "",
      publicUrl: process.env.STANDIN_PUBLIC_URL || undefined,
      store: process.env.VERCEL ? blobStore() : undefined,
      // Decision 76: the hosted desk sends its change events to Steve's own events route.
      events: standinEvents(),
      resultsAfterMinutes: resultsMinutes(),
    });
  }
  return standin;
}

/** Hand the request to the stand-in with the hosting prefix taken off. */
async function forward(request: Request, base: string, waitUntil?: (task: Promise<unknown>) => void): Promise<Response> {
  if (process.env.STEVE_HOST_STANDIN !== "1") return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const path = url.pathname.slice(base.length) || "/";
  const init: RequestInit = { method: request.method, headers: request.headers };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = await request.text();
  try {
    return await hosted().handle(new Request(new URL(path + url.search, url), init), { waitUntil });
  } catch (error) {
    console.error("Hosted desk", { outcome: "failed", error: (error as Error)?.name, message: (error as Error)?.message });
    return Response.json(
      { code: "invalid_request", message: "The desk could not start. Ask the desk administrator to check its settings." },
      { status: 500 },
    );
  }
}

const handler = (request: Request, { waitUntil }: { waitUntil: (task: Promise<unknown>) => void }) =>
  forward(request, DESK_ROUTE, waitUntil);
const api = (path: string, method: "GET" | "PUT" = "GET"): RouteDefinition => ({ method, path: DESK_ROUTE + path, handler });
const write = (path: string): RouteDefinition => ({ method: "POST", path: DESK_ROUTE + path, handler });

export default defineChannel({
  routes: [
    api("/v1/digests"),
    api("/v1/rooms"),
    api("/v1/warrooms"),
    api("/v1/execs"),
    api("/v1/waiting"),
    api("/v1/receipts"),
    api("/v1/links"),
    api("/v1/cards/:id"),
    api("/v1/cards/:id/activity"),
    api("/v1/cards/:id/results"),
    write("/v1/cards/:id/checks"),
    write("/v1/cards/:id/decisions"),
    write("/v1/cards/:id/actions"),
    write("/v1/cards/:id/claim"),
    write("/v1/cards/:id/release"),
    write("/v1/cards/:id/suggestions"),
    write("/v1/drafts"),
    write("/v1/rooms/:roomId/joins"),
    api("/v1/spaces"),
    write("/v1/spaces/connections"),
    api("/v1/schedule"),
    write("/v1/schedule/:itemId/actions"),
    api(ROLE_PATH, "PUT"),
    write(SPIKE_PATH),
    write(RESET_PATH),
    // A card's public page, for link previews: /eve/v1/desk/cards/<id>.
    { method: "GET", path: DESK_ROUTE + "/cards/:id", handler: (request) => forward(request, PAGE_BASE) },
  ],
});
