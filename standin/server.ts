import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { ACTOR_HEADER } from "../agent/lib/actor.ts";
import { CARD_PAGE_PATH, createDesk, DeskError, type ActorMap, type Fixture } from "./desk.ts";

type StandinOptions = {
  fixture: Fixture;
  actors: ActorMap | (() => ActorMap);
  token: string;
  now?: () => number;
  /** The stand-in's public address, for card links (map P13). */
  publicUrl?: string;
};

function problem(status: number, code: DeskError["problem"]["code"], message: string) {
  return Response.json({ code, message }, { status });
}

export function createStandin({ fixture, actors, token, now, publicUrl }: StandinOptions) {
  if (!token.trim()) throw new Error("Set DESK_TOKEN before starting the stand-in.");
  const expected = Buffer.from(token);
  const desk = createDesk(fixture, now, { publicUrl });

  async function handle(request: Request): Promise<Response> {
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
      const path = new URL(request.url).pathname;
      const actorMap = typeof actors === "function" ? actors() : actors;
      if (request.method === "GET" && path === "/v1/digests") {
        return Response.json({ digests: desk.listDigests(actorMap) });
      }
      const actor = request.headers.get(ACTOR_HEADER) ?? "";
      const person = desk.identify(actor, actorMap);
      if (request.method === "GET" && path === "/v1/waiting") {
        return Response.json({ cards: desk.listWaiting(person) });
      }
      const query = new URL(request.url).searchParams;
      if (request.method === "GET" && path === "/v1/receipts") {
        return Response.json({ receipts: desk.listReceipts(person, query.get("since")) });
      }
      if (request.method === "GET" && path === "/v1/links") {
        return Response.json(desk.resolveLink(person, query.get("url")));
      }
      const card = /^\/v1\/cards\/([^/]+)(?:\/(checks|decisions|actions|activity))?$/.exec(path);
      if (card) {
        const id = decodeURIComponent(card[1]);
        const operation = card[2];
        if (request.method === "GET") {
          if (!operation) return Response.json(desk.getCard(person, id));
          if (operation === "activity") return Response.json({ receipts: desk.listActivity(person, id) });
        }
        if (request.method === "POST" && (operation === "checks" || operation === "decisions" || operation === "actions")) {
          const body: unknown = await request.json().catch(() => undefined);
          if (operation === "checks") return Response.json(desk.checkEdit(person, id, body));
          const key = request.headers.get("idempotency-key");
          return Response.json(desk.write(actor, person, id, operation, key, body));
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
    const standin = createStandin({ fixture, actors: readActors, token, publicUrl: process.env.STANDIN_PUBLIC_URL || undefined });
    console.log(`Stand-in desk listening at ${await standin.listen(port)}`);
  } catch {
    console.error("Could not start the stand-in. Check DESK_TOKEN, STANDIN_PORT and STANDIN_FIXTURE.");
    process.exitCode = 1;
  }
}
