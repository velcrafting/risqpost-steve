/**
 * Decision 79: what Steve remembers about a card. This is the one exception to
 * architecture rule 4, approved by the owner on 5 December 2026.
 *
 * - **Places:** the Slack messages that show the card in full, and as whom each
 *   was drawn, so a change at the desk redraws them where they are.
 * - **Followers:** people who asked to hear when the card moves (Watch), or who
 *   passed it on (a second approval, an escalation), and the thread to tell them in.
 * - **Results watchers (decision 91):** once a card is decided, the people to tell
 *   how it landed, and the thread to tell them in.
 *
 * Nothing from the card itself is kept: Steve reads it again from the desk as
 * each person, every time. Entries expire after a week.
 */
export const TRAIL_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;

export type Place = {
  /** The conversation and message that show the card. */
  channel: string;
  ts: string;
  /** Who the card was drawn for: the desk decides what this actor may see. */
  actor: string;
  /** The digest the card came from, carried on its buttons. */
  digestTs?: string;
  /**
   * In a room: the Slack user the card waited on when the room was last told,
   * "" for nobody. Steve tells the room again only when this changes.
   */
  owner?: string;
  /** Milliseconds since the epoch, after which the entry is dropped. */
  until: number;
};

export type Follower = {
  actor: string;
  userId: string;
  /** Where to tell them: their DM, in the card's own thread. */
  channel: string;
  threadTs: string;
  /** The desk's id for them, once known from their own receipt: their own actions aren't news. */
  personId?: string;
  /** Desk activity before this time is already known to them. */
  since: string;
  /** Receipts at `since` or later that they have already been told about. */
  seen?: string[];
  until: number;
};

/** Decision 91: someone who decided or followed a finished card, waiting to hear how it landed. */
export type ResultWatcher = { actor: string; userId: string; channel: string; threadTs: string; until: number };

export type Trail = { places: Place[]; followers: Follower[]; results?: ResultWatcher[] };

export interface TrailStore {
  load(cardId: string): Promise<{ trail: Trail; tag: string | null }>;
  /** Save if still at `tag`; false when someone else saved first. */
  save(cardId: string, trail: Trail, tag: string | null): Promise<boolean>;
}

const empty = (): Trail => ({ places: [], followers: [], results: [] });

export function memoryTrailStore(): TrailStore {
  const saved = new Map<string, { trail: Trail; tag: number }>();
  return {
    async load(cardId) {
      const found = saved.get(cardId);
      return found ? { trail: structuredClone(found.trail), tag: String(found.tag) } : { trail: empty(), tag: null };
    },
    async save(cardId, trail, tag) {
      const found = saved.get(cardId);
      if ((found ? String(found.tag) : null) !== tag) return false;
      saved.set(cardId, { trail: structuredClone(trail), tag: (found?.tag ?? 0) + 1 });
      return true;
    },
  };
}

/** A private Vercel Blob per card. The deployment's own Blob credential comes from the environment. */
export function blobTrailStore(prefix = "steve/trail/"): TrailStore {
  const pathname = (cardId: string) => `${prefix}${encodeURIComponent(cardId)}.json`;
  return {
    async load(cardId) {
      const { get } = await import("@vercel/blob");
      const found = await get(pathname(cardId), { access: "private", useCache: false, headers: { "accept-encoding": "identity" } });
      if (!found || !found.stream) return { trail: empty(), tag: null };
      const trail = JSON.parse(await new Response(found.stream).text()) as Trail;
      return { trail: { places: trail.places ?? [], followers: trail.followers ?? [], results: trail.results ?? [] }, tag: found.blob.etag.replace(/^W\//, "") };
    },
    async save(cardId, trail, tag) {
      const { put } = await import("@vercel/blob");
      try {
        await put(pathname(cardId), JSON.stringify(trail), {
          access: "private", contentType: "application/json", addRandomSuffix: false,
          ...(tag ? { ifMatch: tag } : { allowOverwrite: false }),
        });
        return true;
      } catch (error) {
        const { name = "", message = "" } = error as Error;
        if (/PreconditionFailed|AlreadyExists/i.test(name) || /precondition|already exists/i.test(message)) return false;
        throw error;
      }
    },
  };
}

let store: TrailStore | undefined;

/** Hosted: a Blob. Elsewhere: memory, which a restart clears. */
export function trailStore(): TrailStore {
  store ??= process.env.VERCEL ? blobTrailStore() : memoryTrailStore();
  return store;
}

/** For tests. */
export function setTrailStore(next: TrailStore | undefined) {
  store = next;
}

/** Change one card's trail; drop expired entries. Retries once on a race; never throws. */
export async function updateTrail(cardId: string, change: (trail: Trail) => void, now = Date.now()): Promise<Trail | null> {
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const { trail, tag } = await trailStore().load(cardId);
      trail.places = trail.places.filter(place => place.until > now);
      trail.followers = trail.followers.filter(follower => follower.until > now);
      trail.results = (trail.results ?? []).filter(watcher => watcher.until > now);
      change(trail);
      if (await trailStore().save(cardId, trail, tag)) return trail;
    }
    console.warn("Card trail", { cardId, outcome: "save_conflict" });
  } catch {
    console.warn("Card trail", { cardId, outcome: "store_unavailable" });
  }
  return null;
}

export async function readTrail(cardId: string, now = Date.now()): Promise<Trail> {
  try {
    const { trail } = await trailStore().load(cardId);
    return {
      places: trail.places.filter(place => place.until > now),
      followers: trail.followers.filter(follower => follower.until > now),
      results: (trail.results ?? []).filter(watcher => watcher.until > now),
    };
  } catch {
    console.warn("Card trail", { cardId, outcome: "store_unavailable" });
    return empty();
  }
}

const samePlace = (a: Pick<Place, "channel" | "ts">, b: Pick<Place, "channel" | "ts">) => a.channel === b.channel && a.ts === b.ts;

export function addPlace(cardId: string, place: Omit<Place, "until">, now = Date.now()) {
  return updateTrail(cardId, trail => {
    trail.places = trail.places.filter(other => !samePlace(other, place));
    trail.places.push({ ...place, until: now + TRAIL_DAYS * DAY });
  }, now);
}

/** Remember who a room was last told the card waits on. */
export function setPlaceOwner(cardId: string, place: Pick<Place, "channel" | "ts">, owner: string) {
  return updateTrail(cardId, trail => {
    for (const other of trail.places) if (samePlace(other, place)) other.owner = owner;
  });
}

export function removePlace(cardId: string, place: Pick<Place, "channel" | "ts">) {
  return updateTrail(cardId, trail => {
    trail.places = trail.places.filter(other => !samePlace(other, place));
  });
}

/** Follow a card, or move an existing follow to a new thread and time. */
export function follow(cardId: string, follower: Omit<Follower, "until">, now = Date.now()) {
  return updateTrail(cardId, trail => {
    trail.followers = trail.followers.filter(other => other.actor !== follower.actor);
    trail.followers.push({ ...follower, until: now + TRAIL_DAYS * DAY });
  }, now);
}

/** Mark activity up to `since` as known to this person, if they follow the card. */
export function caughtUp(cardId: string, actor: string, since: string, { personId, seen = [] }: { personId?: string; seen?: string[] } = {}) {
  return updateTrail(cardId, trail => {
    for (const follower of trail.followers) {
      if (follower.actor !== actor) continue;
      if (follower.since < since) {
        follower.since = since;
        follower.seen = [];
      }
      follower.seen = [...new Set([...(follower.seen ?? []), ...seen])].slice(-20);
      if (personId) follower.personId = personId;
    }
  });
}

export function unfollow(cardId: string, actor: string) {
  return updateTrail(cardId, trail => {
    trail.followers = trail.followers.filter(other => other.actor !== actor);
  });
}

/** Decision 91: tell this person how the card landed, in this thread, once the desk has results. */
export function watchResults(cardId: string, watcher: Omit<ResultWatcher, "until">, now = Date.now()) {
  return updateTrail(cardId, trail => {
    trail.results = (trail.results ?? []).filter(other => other.actor !== watcher.actor);
    trail.results.push({ ...watcher, until: now + TRAIL_DAYS * DAY });
  }, now);
}

/** Decision 91: they have been told. */
export function resultsTold(cardId: string, actor: string) {
  return updateTrail(cardId, trail => {
    trail.results = (trail.results ?? []).filter(other => other.actor !== actor);
  });
}
