/**
 * Where a hosted stand-in keeps what happened, so a restart doesn't undo a
 * decision. The desk's state is the fixture plus the writes made since it
 * started, so the log holds only those: when it started, each accepted write
 * in order, and any role switches. A new instance replays the log.
 *
 * Locally the stand-in runs without a store and keeps everything in memory.
 */
export type LoggedWrite = {
  /** Milliseconds since the epoch, when the desk accepted the write. */
  at: number;
  actor: string;
  person: string;
  card: string;
  /** A join (decision 88) names the room in `card`; a connection (decision 90) names nothing there; a listening spike (decision 92) names its war room and no person. Claims and releases (decision 75) carry no receipt, and since decision 83 an optional key and body. Drafts and suggestions (decision 82) carry no receipt; a draft's card is the card it made. */
  operation: "decisions" | "actions" | "claim" | "release" | "drafts" | "suggestions" | "joins" | "spaces" | "spike" | "schedule";
  key: string | null;
  body: unknown;
  /** The receipt id the desk gave this write, so a replay gives the same one. */
  receipt?: string;
};

export type DeskLog = {
  version: 1;
  started_at: number;
  /** Role switches on top of the configured actor map: actor id to fixture person id. */
  actors: Record<string, string>;
  writes: LoggedWrite[];
};

export interface LogStore {
  /** The log and a tag for it, or null before the first save. */
  load(): Promise<{ log: DeskLog; tag: string } | null>;
  /** Save the log if it is still at `tag`; return the new tag, or null if someone else saved first. */
  save(log: DeskLog, tag: string | null): Promise<string | null>;
}

/** An in-memory store, for tests. */
export function memoryStore(): LogStore & { saves: number } {
  let saved: { log: DeskLog; tag: string } | null = null;
  return {
    saves: 0,
    async load() {
      return saved && { log: structuredClone(saved.log), tag: saved.tag };
    },
    async save(log, tag) {
      if ((saved?.tag ?? null) !== tag) return null;
      this.saves += 1;
      saved = { log: structuredClone(log), tag: String(this.saves) };
      return saved.tag;
    },
  };
}

/** An ETag as a conditional save compares it: without a weak marker. */
export const strongTag = (etag: string) => etag.replace(/^W\//, "");

/**
 * A private Vercel Blob. The deployment's own Blob credential comes from the
 * environment; the SDK loads on first use.
 */
export function blobStore(pathname = "standin/desk-log.json"): LogStore {
  return {
    async load() {
      const { get } = await import("@vercel/blob");
      // Ask for the bytes as stored: a compressed response can carry a changed
      // (weak) ETag that a conditional save never matches, and the desk stalls.
      const found = await get(pathname, { access: "private", useCache: false, headers: { "accept-encoding": "identity" } });
      if (!found || !found.stream) return null;
      const text = await new Response(found.stream).text();
      return { log: JSON.parse(text) as DeskLog, tag: strongTag(found.blob.etag) };
    },
    async save(log, tag) {
      const { put } = await import("@vercel/blob");
      try {
        const saved = await put(pathname, JSON.stringify(log), {
          access: "private",
          contentType: "application/json",
          addRandomSuffix: false,
          ...(tag ? { ifMatch: tag } : { allowOverwrite: false }),
        });
        return saved.etag;
      } catch (error) {
        const name = (error as Error).name ?? "";
        if (/PreconditionFailed|AlreadyExists/i.test(name) || /precondition|already exists/i.test((error as Error).message)) return null;
        throw error;
      }
    },
  };
}
