import { randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { ACTOR_HEADER } from "../agent/lib/actor.ts";
import { signedEvent } from "../agent/lib/desk-events.ts";
import { CARD_PAGE_PATH, createDesk, DeskError, type ActorMap, type Fixture } from "./desk.ts";
import type { DeskLog, LogStore } from "./store.ts";

type StandinOptions = {
  fixture: Fixture;
  actors: ActorMap | (() => ActorMap);
  token: string;
  now?: () => number;
  /** The stand-in's public address, for card links (map P13). */
  publicUrl?: string;
  /** Hosted only: where accepted writes are kept, so a restart doesn't undo them. */
  store?: LogStore;
  /** Decision 76: where to send a signed `card.changed` event after each change, and the shared secret. */
  events?: { url: string; secret: string };
  /** Decision 91: minutes from a decision to its made-up results. */
  resultsAfterMinutes?: number;
  /** Decision 91: run a task later (the results event). Tests pass their own. */
  later?: (task: () => Promise<void>, ms: number, context: HandleContext) => void;
};

/** Wait, then run; a host keeps the request alive for it. */
const waitThen = (task: () => Promise<void>, ms: number, context: HandleContext) => {
  const done = new Promise<void>(resolve => setTimeout(resolve, ms)).then(task);
  context.waitUntil?.(done);
};

/** Lets a host keep the request alive until the change event is sent. */
type HandleContext = { waitUntil?: (task: Promise<unknown>) => void };

/** Role switches go here: a stand-in route, not part of the desk contract. */
export const ROLE_PATH = "/standin/actors";

/** Decision 92: fire a made-up listening spike. A stand-in route, not part of the desk contract. */
export const SPIKE_PATH = "/standin/spike";

/** Decision 101: start the desk over from the fixture, due times counted from now. Role switches stay. A stand-in route, not part of the desk contract. */
export const RESET_PATH = "/standin/reset";

function problem(status: number, code: DeskError["problem"]["code"], message: string) {
  return Response.json({ code, message }, { status });
}

export function createStandin({ fixture, actors, token, now = Date.now, publicUrl, store, events, resultsAfterMinutes, later = waitThen }: StandinOptions) {
  if (!token.trim()) throw new Error("Set DESK_TOKEN before starting the stand-in.");
  const expected = Buffer.from(token);
  // While a log replays, the desk's clock reads each write's own time.
  let replayClock: number | undefined;
  const clock = () => replayClock ?? now();
  let replayId: string | undefined;
  const newId = () => replayId ?? randomUUID();
  // Decision 85: a person's chat actors, from the actor map, so Steve can mention them.
  const actorsOf = (personId: string) => Object.entries(actorMap()).filter(([, id]) => id === personId).map(([actor]) => actor);
  let desk = createDesk(fixture, clock, { publicUrl, newId, actorsOf, resultsAfterMinutes });
  const people = new Map(fixture.people.map((person) => [person.id, person]));
  let log: DeskLog | null = null;
  let tag: string | null = null;

  function replay(next: DeskLog) {
    replayClock = next.started_at;
    const fresh = createDesk(fixture, clock, { publicUrl, newId, actorsOf, resultsAfterMinutes });
    for (const write of next.writes) {
      if (write.operation === "spike") {
        replayClock = write.at;
        try { fresh.fireSpike(write.card || undefined); } catch { /* The fixture changed since. */ }
        continue;
      }
      const person = people.get(write.person);
      if (!person) continue;
      replayClock = write.at;
      replayId = write.receipt;
      try {
        if (write.operation === "claim" || write.operation === "release") fresh[write.operation](person, write.card, write.key, write.body);
        else if (write.operation === "drafts") fresh.proposeDraft(write.actor, person, write.key, write.body);
        else if (write.operation === "joins") fresh.requestRoomJoin(person, write.card);
        else if (write.operation === "spaces") fresh.connectSpaces(person, write.body);
        else if (write.operation === "schedule") fresh.actOnScheduled(person, write.card, write.key, write.body, actorMap());
        else if (write.operation === "suggestions") fresh.suggestEdit(write.actor, person, write.card, write.key, write.body);
        else fresh.write(write.actor, person, write.card, write.operation, write.key, write.body);
      } catch {
        // The fixture changed since this write; skip it.
      }
    }
    replayClock = undefined;
    replayId = undefined;
    desk = fresh;
    log = next;
  }

  /** Catch up with the store: replay when someone else saved since. */
  async function sync(): Promise<void> {
    if (!store) return;
    const loaded = await store.load();
    if (loaded) {
      if (loaded.tag !== tag) {
        tag = loaded.tag;
        replay(loaded.log);
      }
      return;
    }
    const started: DeskLog = { version: 1, started_at: now(), actors: {}, writes: [] };
    const saved = await store.save(started, null);
    if (saved === null) return sync();
    tag = saved;
    replay(started);
  }

  /** Append to the log and save; on a race, catch up and try once more. */
  async function record<T>(change: (log: DeskLog, result: T) => void, apply: () => T): Promise<T> {
    if (!store) return apply();
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await sync();
      const result = apply();
      const next = structuredClone(log!);
      change(next, result);
      let saved: string | null;
      try {
        saved = await store.save(next, tag);
      } catch (error) {
        tag = null; // The desk ran ahead of the log: replay on the next request.
        throw error;
      }
      if (saved !== null) {
        tag = saved;
        log = next;
        return result;
      }
    }
    console.warn("Stand-in log", { outcome: "save_conflict", writes: log?.writes.length ?? 0 });
    tag = null; // The last attempt changed the desk but not the log: replay on the next request.
    throw new DeskError(503, { code: "invalid_request", message: "The desk was busy. Try again." });
  }

  const actorMap = (): ActorMap => ({ ...(typeof actors === "function" ? actors() : actors), ...(log?.actors ?? localRoles) });
  const localRoles: Record<string, string> = {};

  /** Decision 76: tell Steve the card changed. A failed delivery never undoes the write. */
  function announce(cardId: string, context: HandleContext) {
    const version = desk.cardVersion(cardId);
    if (!events || version === undefined) return;
    const { body, headers } = signedEvent({
      id: `${cardId}:${version}`, type: "card.changed", card_id: cardId, version, at: new Date(now()).toISOString(),
    }, events.secret, now());
    const sent = fetch(events.url, { method: "POST", headers, body })
      .then((response) => { if (!response.ok) console.warn("Change event", { outcome: response.status }); })
      .catch(() => console.warn("Change event", { outcome: "unreachable" }));
    context.waitUntil?.(sent);
  }

  /** Decision 91: once a decided card's results are in, say so, signed like a change. */
  function announceResults(cardId: string, context: HandleContext) {
    const due = desk.resultsDueAt(cardId);
    if (!events || due === undefined) return;
    later(async () => {
      const { body, headers } = signedEvent({ id: `${cardId}:results`, type: "card.results", card_id: cardId, at: new Date(due).toISOString() }, events.secret, Date.now());
      await fetch(events.url, { method: "POST", headers, body })
        .then((response) => { if (!response.ok) console.warn("Results event", { outcome: response.status }); })
        .catch(() => console.warn("Results event", { outcome: "unreachable" }));
    }, Math.max(0, due - now()), context);
  }

  /** Decision 92: tell Steve listening saw a spike, signed like a change. */
  function announceSpike(warroomId: string, context: HandleContext) {
    if (!events) return;
    const { body, headers } = signedEvent({
      id: `${warroomId}:${now()}`, type: "listening.spike", warroom_id: warroomId, at: new Date(now()).toISOString(),
    }, events.secret, now());
    const sent = fetch(events.url, { method: "POST", headers, body })
      .then((response) => { if (!response.ok) console.warn("Spike event", { outcome: response.status }); })
      .catch(() => console.warn("Spike event", { outcome: "unreachable" }));
    context.waitUntil?.(sent);
  }

  async function handle(request: Request, context: HandleContext = {}): Promise<Response> {
    // A card's own page is public and shows nothing from the card: the decision lives in Slack.
    const pagePath = new URL(request.url).pathname;
    if (request.method === "GET" && pagePath.startsWith(CARD_PAGE_PATH)) {
      return new Response(
        "<!doctype html><meta charset=utf-8><title>Steve</title><p>This decision lives in Slack. Open Steve there to see it.</p>",
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    }
    const supplied = Buffer.from(/^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return problem(401, "unauthorized", "Send the desk service credential.");
    }

    try {
      await sync();
      const path = new URL(request.url).pathname;
      if (request.method === "PUT" && path === ROLE_PATH) {
        const body: unknown = await request.json().catch(() => undefined);
        const { actor, person } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
        if (typeof actor !== "string" || typeof person !== "string" || !people.has(person)) {
          return problem(422, "invalid_request", "Send an actor and a fixture person id.");
        }
        await record((next) => { next.actors[actor] = person; }, () => { localRoles[actor] = person; });
        return Response.json({ actor, person, display_name: people.get(person)!.display_name });
      }
      if (request.method === "POST" && path === SPIKE_PATH) {
        const body: unknown = await request.json().catch(() => ({}));
        const wanted = body && typeof body === "object" && typeof (body as { warroom_id?: unknown }).warroom_id === "string"
          ? (body as { warroom_id: string }).warroom_id : undefined;
        const at = now();
        const fired = await record(
          (next, fired) => { next.writes.push({ at, actor: "", person: "", card: fired.warroom_id, operation: "spike", key: null, body: null }); },
          () => desk.fireSpike(wanted),
        );
        announce(fired.card_id, context);
        announceSpike(fired.warroom_id, context);
        return Response.json(fired, { status: 201 });
      }
      if (request.method === "POST" && path === RESET_PATH) {
        const at = now();
        for (let attempt = 0; attempt < 2; attempt++) {
          if (store) await sync();
          const fresh: DeskLog = { version: 1, started_at: at, actors: log?.actors ?? {}, writes: [] };
          if (store) {
            const saved = await store.save(fresh, tag);
            if (saved === null) continue;
            tag = saved;
          }
          replay(fresh);
          return Response.json({ started_at: new Date(at).toISOString() });
        }
        return problem(503, "invalid_request", "The desk was busy. Try again.");
      }
      const map = actorMap();
      if (request.method === "GET" && path === "/v1/digests") {
        return Response.json({ digests: desk.listDigests(map) });
      }
      if (request.method === "GET" && path === "/v1/rooms") {
        return Response.json({ rooms: desk.listRooms(map) });
      }
      if (request.method === "GET" && path === "/v1/execs") {
        return Response.json({ execs: desk.listExecs(map) });
      }
      if (request.method === "GET" && path === "/v1/schedule") {
        return Response.json(desk.listSchedule(map));
      }
      if (request.method === "GET" && path === "/v1/warrooms") {
        return Response.json({ warrooms: desk.listWarRooms(map) });
      }
      const actor = request.headers.get(ACTOR_HEADER) ?? "";
      const person = desk.identify(actor, map);
      if (request.method === "GET" && path === "/v1/waiting") {
        return Response.json({ cards: desk.listWaiting(person) });
      }
      if (request.method === "GET" && path === "/v1/spaces") {
        return Response.json(desk.listSpaces());
      }
      if (request.method === "POST" && path === "/v1/spaces/connections") {
        // Decision 90: the desk decides who may connect, and records it.
        const body: unknown = await request.json().catch(() => undefined);
        const key = request.headers.get("idempotency-key");
        const at = now();
        const list = await record(
          (next) => { next.writes.push({ at, actor, person: person.id, card: "", operation: "spaces", key, body }); },
          () => desk.connectSpaces(person, body),
        );
        return Response.json(list);
      }
      const query = new URL(request.url).searchParams;
      if (request.method === "GET" && path === "/v1/receipts") {
        return Response.json({ receipts: desk.listReceipts(person, query.get("since")) });
      }
      if (request.method === "GET" && path === "/v1/links") {
        return Response.json(desk.resolveLink(person, query.get("url")));
      }
      if (request.method === "POST" && path === "/v1/drafts") {
        const body: unknown = await request.json().catch(() => undefined);
        const key = request.headers.get("idempotency-key");
        const at = now();
        const made = await record(
          (next, made) => { next.writes.push({ at, actor, person: person.id, card: made.id, operation: "drafts", key, body }); },
          () => desk.proposeDraft(actor, person, key, body),
        );
        announce(made.id, context);
        return Response.json(made, { status: 201 });
      }
      const scheduled = /^\/v1\/schedule\/([^/]+)\/actions$/.exec(path);
      if (scheduled && request.method === "POST") {
        // Decision 93: the desk decides who may approve or move a scheduled item.
        const itemId = decodeURIComponent(scheduled[1]);
        const body: unknown = await request.json().catch(() => undefined);
        const key = request.headers.get("idempotency-key");
        const at = now();
        const item = await record(
          (next) => { next.writes.push({ at, actor, person: person.id, card: itemId, operation: "schedule", key, body }); },
          () => desk.actOnScheduled(person, itemId, key, body, map),
        );
        return Response.json(item);
      }
      const join = /^\/v1\/rooms\/([^/]+)\/joins$/.exec(path);
      if (join && request.method === "POST") {
        // Decision 88: the desk decides who may join a room.
        const roomId = decodeURIComponent(join[1]);
        const key = request.headers.get("idempotency-key");
        const at = now();
        const answer = await record(
          (next) => { next.writes.push({ at, actor, person: person.id, card: roomId, operation: "joins", key, body: null }); },
          () => desk.requestRoomJoin(person, roomId),
        );
        return Response.json(answer);
      }
      const card = /^\/v1\/cards\/([^/]+)(?:\/(checks|decisions|actions|activity|claim|release|suggestions|results))?$/.exec(path);
      if (card) {
        const id = decodeURIComponent(card[1]);
        const operation = card[2];
        if (request.method === "GET") {
          if (!operation) return Response.json(desk.getCard(person, id));
          if (operation === "activity") return Response.json({ receipts: desk.listActivity(person, id) });
          if (operation === "results") return Response.json(desk.getCardResults(person, id));
        }
        if (request.method === "POST" && (operation === "claim" || operation === "release")) {
          // Decision 83: an optional version and Idempotency-Key make a retry safe.
          const text = await request.text();
          let body: unknown = null;
          if (text.trim()) {
            try { body = JSON.parse(text); } catch { return problem(422, "invalid_request", "Send the body as JSON."); }
          }
          const key = request.headers.get("idempotency-key");
          const at = now();
          const before = desk.cardVersion(id);
          const card = await record(
            (next) => { next.writes.push({ at, actor, person: person.id, card: id, operation, key, body }); },
            () => desk[operation](person, id, key, body),
          );
          if (card.version !== before) announce(id, context);
          return Response.json(card);
        }
        if (request.method === "POST" && operation === "suggestions") {
          const body: unknown = await request.json().catch(() => undefined);
          const key = request.headers.get("idempotency-key");
          const at = now();
          const before = desk.cardVersion(id);
          const suggested = await record(
            (next) => { next.writes.push({ at, actor, person: person.id, card: id, operation: "suggestions", key, body }); },
            () => desk.suggestEdit(actor, person, id, key, body),
          );
          if (suggested.version !== before) announce(id, context);
          return Response.json(suggested);
        }
        if (request.method === "POST" && (operation === "checks" || operation === "decisions" || operation === "actions")) {
          const body: unknown = await request.json().catch(() => undefined);
          if (operation === "checks") return Response.json(desk.checkEdit(person, id, body));
          const key = request.headers.get("idempotency-key");
          const at = now();
          const before = desk.cardVersion(id);
          const receipt = await record(
            (next, receipt) => {
              next.writes.push({ at, actor, person: person.id, card: id, operation, key, body, receipt: receipt.id });
            },
            () => desk.write(actor, person, id, operation, key, body),
          );
          // A repeated key changes nothing, so it announces nothing.
          if (desk.cardVersion(id) !== before) {
            announce(id, context);
            if (operation === "decisions") announceResults(id, context);
          }
          return Response.json(receipt);
        }
      }
      return problem(404, "not_found", "This operation was not found.");
    } catch (error) {
      if (error instanceof DeskError) return Response.json(error.problem, { status: error.status });
      if (error instanceof URIError) return problem(404, "not_found", "This card was not found.");
      return problem(500, "invalid_request", "The desk could not complete the request. Ask the desk administrator to check its settings.");
    }
  }

  const server = createServer(async (incoming, outgoing) => {
    let response: Response;
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headersDistinct)) {
        for (const entry of value ?? []) headers.append(name, entry);
      }
      const method = incoming.method;
      const options: RequestInit & { duplex?: "half" } = { method, headers };
      if (method !== "GET" && method !== "HEAD") {
        options.body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
        options.duplex = "half";
      }
      response = await handle(new Request(new URL(incoming.url ?? "/", "http://127.0.0.1"), options));
    } catch {
      response = problem(422, "invalid_request", "Send a valid HTTP request.");
    }
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(await response.text());
  });

  return {
    handle,
    listen(port: number) {
      return new Promise<string>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          const address = server.address();
          if (address && typeof address !== "string") resolve(`http://127.0.0.1:${address.port}`);
        });
      });
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        if (!server.listening) return resolve();
        server.close((error) => error ? reject(error) : resolve());
      });
    },
  };
}

/** Decision 76: send change events when both the address and the secret are set. */
export function standinEvents(url = process.env.DESK_EVENTS_URL, secret = process.env.DESK_EVENTS_SECRET) {
  url = url?.trim();
  secret = secret?.trim();
  return url && secret ? { url, secret } : undefined;
}

/** Decision 91: `STANDIN_RESULTS_MINUTES`, when set to a number of minutes. */
export function resultsMinutes(value = process.env.STANDIN_RESULTS_MINUTES) {
  const minutes = Number(value);
  return value?.trim() && Number.isFinite(minutes) && minutes >= 0 ? minutes : undefined;
}

function readActors(): ActorMap {
  let source: string;
  try {
    source = readFileSync(new URL("./actors.local.json", import.meta.url), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const actors: unknown = JSON.parse(source);
  if (!actors || typeof actors !== "object" || Array.isArray(actors) ||
      Object.values(actors).some((id) => typeof id !== "string")) {
    throw new Error("Use an object from actor ids to fixture person ids in standin/actors.local.json.");
  }
  return actors as ActorMap;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const token = process.env.DESK_TOKEN;
    if (!token?.trim()) throw new Error("Set DESK_TOKEN before starting the stand-in.");
    const port = Number(process.env.STANDIN_PORT ?? "8787");
    if (!Number.isInteger(port) || port < 0 || port > 65_535) {
      throw new Error("Set STANDIN_PORT to a whole number from 0 to 65535.");
    }
    const source = process.env.STANDIN_FIXTURE ?? new URL(
      "../desks/risqpost/fixtures/desk.json", import.meta.url,
    );
    const fixture: Fixture = JSON.parse(readFileSync(source, "utf8"));
    const standin = createStandin({
      fixture, actors: readActors, token, publicUrl: process.env.STANDIN_PUBLIC_URL || undefined,
      events: standinEvents(), resultsAfterMinutes: resultsMinutes(),
    });
    console.log(`Stand-in desk listening at ${await standin.listen(port)}`);
  } catch {
    console.error("Could not start the stand-in. Check DESK_TOKEN, STANDIN_PORT and STANDIN_FIXTURE.");
    process.exitCode = 1;
  }
}
