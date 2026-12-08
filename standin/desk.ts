import { randomUUID } from "node:crypto";
import type {
  AllowedAction, Card, CardState, CardSummary, ChatPlace, CheckResult, Digest, Person, Problem, Receipt, Room, WarRoom, JoinAnswer,
  SpaceList, CardResult, Signal,
  Schedule, ScheduledItem,
} from "../agent/lib/desk-types.ts";

type FixturePerson = Person & { role: string };
type Reason = Card["escalation_reasons"][number] & { to: string };
type Check = { id: string; message: string } & (
  | { kind: "max_length"; limit: number }
  | { kind: "banned_phrase"; phrases: string[] }
);
type Group = {
  id: string;
  label: string;
  visible_to: "all" | string[];
  deciders: string[];
  approvers: string[];
  second_approval: boolean;
  checks: string[];
  escalation_reasons: Reason[];
  /** Decision 83: the reasons a person picks to skip or decline, and whether a hold needs their note. */
  skip_reasons: Card["escalation_reasons"];
  decline_reasons: Card["escalation_reasons"];
  hold_note_required: boolean;
};

/** Decision 80: a room the desk wants in chat, with its members as fixture people. */
type FixtureRoom = Pick<Room, "id" | "name" | "purpose" | "kind" | "space"> & {
  people: string[];
  managers: string[];
  /** Topic routing: the cards that belong here. An escalations room takes every urgent or escalated card instead. */
  cards?: string[];
};

/** Decision 86: a group the desk would run a war room for, with its people as fixture people. */
type FixtureWarRoom = Pick<WarRoom, "id" | "slug"> & {
  group: string; responders: string[]; execs: string[]; managers: string[];
  /** Decision 92: what listening sees when a spike is fired, and the crisis card it makes. */
  spike?: Pick<Signal, "label" | "metric" | "window_minutes" | "baseline" | "current" | "series"> & {
    samples: { author: string; text: string }[];
    card: Pick<Card, "title" | "priority" | "item" | "why" | "choices"> & { due_in_minutes: number };
  };
};

/** Decision 82: where a drafted reply to a chat thread goes, if this desk takes drafts. */
type FixtureDrafts = { group: string; title: string; why: string; due_in_minutes: number };

/** Decision 93: one scheduled item, due some minutes from the stand-in's start. */
type FixtureScheduled = Pick<ScheduledItem, "id" | "space" | "title" | "where" | "status"> & { in_minutes: number; owner: string };

/** Decision 90: a part of the desk a chat workspace can connect. */
type FixtureSpace = { id: string; label: string; detail?: string };

export type Fixture = {
  desk: { id: string; label: string; group_word: string };
  /** Decision 90: the desk's word for a space, and its spaces. */
  space_word?: string;
  spaces?: FixtureSpace[];
  rooms?: FixtureRoom[];
  warrooms?: FixtureWarRoom[];
  /** Decision 93: what the desk has scheduled, and its name for the schedule. */
  schedule?: { title: string; items: FixtureScheduled[] };
  /** Decision 87: the people who get the executive brief. */
  execs?: string[];
  drafts?: FixtureDrafts;
  people: FixturePerson[];
  checks: Check[];
  groups: Group[];
  cards: (Pick<Card, "id" | "title" | "priority" | "item" | "why" | "choices" | "details" | "held_reason"> & {
    group: string;
    waiting_on: string;
    due_in_minutes: number;
    arrived_minutes_ago?: number;
    /** Decision 86: the desk flags this card as a crisis. */
    crisis?: boolean;
  })[];
};
export type ActorMap = Readonly<Record<string, string>>;

type DeskCard = {
  summary: CardSummary & { due_at: string };
  group: Group;
  state: CardState;
  item: Card["item"];
  why: string;
  choices: Card["choices"];
  waitingOn: string | null;
  escalated: boolean;
  historyNote: string | null;
  receipts: Receipt[];
  /** Fixture text: nobody may act on the card (decision 75). */
  heldReason: string | null;
  /** Who is working on the card, until when (milliseconds). Lapsed claims count as none. */
  claim: { personId: string; until: number } | null;
  /** Who sent the card for approval, so a decline goes back to them. */
  sentBy: string | null;
  /** The drafted choices, so a decline puts them back. */
  drafted: Card["choices"];
  /** The card before each write, by receipt id, so the write can be undone. */
  before: Map<string, Snapshot>;
  /** Decision 82: the chat thread this card answers. */
  replyTo: ChatPlace | null;
  /** Decision 86: a crisis card. */
  crisis: boolean;
};

type Snapshot = Pick<DeskCard, "state" | "waitingOn" | "escalated" | "historyNote" | "choices" | "sentBy">;

/** How long a claim lasts unless renewed, and how long an action can be undone (decision 75). */
export const CLAIM_MINUTES = 15;
export const UNDO_MINUTES = 5;

export class DeskError extends Error {
  readonly status: number;
  readonly problem: Problem;

  constructor(status: number, problem: Problem) {
    super(problem.message);
    this.status = status;
    this.problem = problem;
  }
}

const notFound = () => new DeskError(404, { code: "not_found", message: "This card was not found." });
const invalidRequest = (message: string) => new DeskError(422, { code: "invalid_request", message });
const actorPattern = /^[a-z]+:[A-Za-z0-9]+:[A-Za-z0-9]+$/;

function personView({ id, display_name }: Person, actors: string[] = []): Person {
  return { id, display_name, ...(actors.length && { actors }) };
}

function isWaiting(card: DeskCard) {
  return card.state === "waiting" || card.state === "awaiting_approval";
}

function claimHolder(card: DeskCard, at: number) {
  return card.claim && card.claim.until > at ? card.claim.personId : null;
}

function allowed(card: DeskCard, person: FixturePerson, at: number): AllowedAction[] {
  if (card.heldReason || !isWaiting(card) || card.waitingOn !== person.id) return [];
  const holder = claimHolder(card, at);
  if (holder && holder !== person.id) return [];
  let actions: AllowedAction[];
  if (!card.group.deciders.includes(person.id)) {
    if (!card.escalated) return [];
    actions = ["decide", "hold", "skip"];
  } else {
    actions = ["decide", "edit", "hold", "skip"];
    if (card.group.escalation_reasons.length) actions.push("escalate");
  }
  if (card.state === "awaiting_approval" && card.sentBy) actions.push("decline");
  actions.push(holder ? "release" : "claim");
  return actions;
}

function objectBody(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => !keys.includes(key))) {
    throw invalidRequest("Send a JSON object with the fields for this operation.");
  }
  return value as Record<string, unknown>;
}

/** Where the desk's own card pages live, such as https://desk.example. Without it, cards have no link. */
export type DeskOptions = {
  publicUrl?: string;
  /** Receipt ids; a replay passes the logged ones so receipts keep their ids. */
  newId?: () => string;
  /** Decision 85: the chat actors a person is known by, so a person can be mentioned. */
  actorsOf?: (personId: string) => string[];
  /** Decision 91: how long after a decision the made-up results are in. */
  resultsAfterMinutes?: number;
};

/** Decision 91: the stand-in's default wait before a decided card has results. */
export const RESULTS_MINUTES = 2;

/** The stand-in's card page path. Only the desk knows this format; Steve asks `resolveLink`. */
export const CARD_PAGE_PATH = "/desk/cards/";

export function createDesk(fixture: Fixture, now: () => number = Date.now, { publicUrl, newId = randomUUID, actorsOf, resultsAfterMinutes = RESULTS_MINUTES }: DeskOptions = {}) {
  const view = (person: Person) => personView(person, actorsOf?.(person.id));
  const base = publicUrl ? new URL(publicUrl) : undefined;
  // Card pages sit under the public address's own path, so a hosted desk can live under a prefix.
  const pagePrefix = (base?.pathname.replace(/\/?$/, "") ?? "") + CARD_PAGE_PATH;
  const cardLink = (id: string) => base ? new URL(pagePrefix + encodeURIComponent(id), base).href : undefined;
  const people = new Map(fixture.people.map((person) => [person.id, person]));
  const groups = new Map(fixture.groups.map((group) => [group.id, group]));
  const checks = new Map(fixture.checks.map((check) => [check.id, check]));
  const startedAt = now();
  type CardEntry = Fixture["cards"][number];
  function deskCard(card: CardEntry, from: number): DeskCard {
    const group = groups.get(card.group);
    if (!group) throw new Error("A fixture card refers to a missing group.");
    const { text, author, at, link } = card.item;
    return {
      summary: {
        id: card.id,
        title: card.title,
        group: group.label,
        ...(card.details?.length && { details: card.details.map(({ name, value }) => ({ name, value })) }),
        priority: card.priority,
        version: "1",
        ...(card.held_reason && { held_reason: card.held_reason }),
        due_at: new Date(from + card.due_in_minutes * 60_000).toISOString(),
      },
      group,
      state: "waiting",
      item: {
        text, author, link,
        at: at ?? (card.arrived_minutes_ago === undefined ? undefined
          : new Date(from - card.arrived_minutes_ago * 60_000).toISOString()),
      },
      why: card.why,
      choices: card.choices.map(({ id, label, text }) => ({ id, label, text })),
      waitingOn: card.waiting_on,
      escalated: false,
      historyNote: null,
      receipts: [],
      heldReason: card.held_reason ?? null,
      claim: null,
      sentBy: null,
      drafted: card.choices.map(({ id, label, text }) => ({ id, label, text })),
      before: new Map(),
      replyTo: null,
      crisis: card.crisis === true,
    };
  }
  const cards = new Map<string, DeskCard>(fixture.cards.map((card) => [card.id, deskCard(card, startedAt)]));
  /** Decision 82: cards made from drafts, and suggestions, by request key. */
  const proposals = new Map<string, { actor: string; personId: string; signature: string; cardId: string }>();
  /** Decision 83: claim and release keys already used, with who used them for what. */
  const claimKeys = new Map<string, string>();
  const writes = new Map<string, { actor: string; personId: string; signature: string; receipt: Receipt }>();

  function visibleCard(person: FixturePerson, id: string) {
    const card = cards.get(id);
    if (!card || (card.waitingOn !== person.id &&
        card.group.visible_to !== "all" && !card.group.visible_to.includes(person.id))) {
      throw notFound();
    }
    return card;
  }

  function requireAction(card: DeskCard, person: FixturePerson, action: AllowedAction) {
    if (allowed(card, person, now()).includes(action)) return;
    const assigned = card.waitingOn ? people.get(card.waitingOn) : undefined;
    const holder = claimHolder(card, now());
    let message = "Only an assigned decider can take that action while the card is waiting.";
    if (card.heldReason) {
      message = `Nobody can act on this card now: ${card.heldReason}`;
    } else if (holder && holder !== person.id && card.claim) {
      const name = people.get(holder)?.display_name ?? "Someone else";
      message = `${name} is working on this card until ${new Date(card.claim.until).toISOString().slice(11, 16)} UTC.`;
    } else if (action === "decline" && card.state !== "awaiting_approval") {
      message = "Only a decision sent for approval can be declined.";
    } else if (assigned && assigned.id !== person.id) {
      message = `This card waits on the assigned ${assigned.role}, who can take that action.`;
    } else if (action === "escalate" && !card.group.escalation_reasons.length) {
      message = "Even the assigned decider cannot escalate a card with no escalation reasons.";
    }
    throw new DeskError(403, {
      code: "refused",
      message,
    });
  }

  function listWaiting(person: FixturePerson) {
    return [...cards.values()]
      .filter((card) => card.waitingOn === person.id && isWaiting(card))
      .map((card) => card.summary)
      .sort((a, b) => Number(b.priority === "urgent") - Number(a.priority === "urgent") ||
        a.due_at.localeCompare(b.due_at));
  }

  function listDigests(actors: ActorMap) {
    const digests: Digest[] = [];
    const seen = new Set<string>();
    for (const [actor, id] of Object.entries(actors)) {
      const person = people.get(id);
      if (!actorPattern.test(actor) || !person || seen.has(id)) continue;
      seen.add(id);
      // A card on hold has nothing for anyone to do, so it earns no digest (decision 75).
      const waiting = listWaiting(person).filter((card) => !card.held_reason);
      if (waiting.length) {
        digests.push({
          actor,
          display_name: person.display_name,
          waiting: waiting.length,
          urgent: waiting.filter((card) => card.priority === "urgent").length,
          oldest_due_at: waiting.reduce((earliest, card) =>
            card.due_at < earliest ? card.due_at : earliest, waiting[0].due_at),
        });
      }
    }
    return digests;
  }

  /** Decision 80: every actor mapped to one of these people. */
  function roomActors(ids: string[], actors: ActorMap) {
    return Object.entries(actors).filter(([actor, id]) => actorPattern.test(actor) && ids.includes(id)).map(([actor]) => actor);
  }

  /** Decision 88: people the desk let into a room after a request, by room id. */
  const joined = new Map<string, Set<string>>();

  /** Decision 88: the stand-in lets any person it knows into a room, and lists them there from then on. */
  function requestRoomJoin(person: FixturePerson, roomId: string): JoinAnswer {
    const room = (fixture.rooms ?? []).find((entry) => entry.id === roomId);
    if (!room) throw new DeskError(404, { code: "not_found", message: "This room was not found." });
    if (room.people.includes(person.id) || joined.get(roomId)?.has(person.id)) return { outcome: "approved", message: "You are already in this room." };
    joined.set(roomId, new Set([...(joined.get(roomId) ?? []), person.id]));
    return { outcome: "approved", message: null };
  }

  /** Decision 90: the spaces connected to the chat workspace. */
  const connected = new Set<string>();

  function spaceList(): SpaceList {
    if (!fixture.spaces?.length) throw new DeskError(404, { code: "not_found", message: "This desk has no spaces." });
    return {
      word: fixture.space_word ?? "space",
      spaces: fixture.spaces.map(({ id, label, detail }) => ({ id, label, detail: detail ?? null, connected: connected.has(id) })),
    };
  }

  /** Decision 90: a person who manages a room may connect spaces. Connecting only adds. */
  function connectSpaces(person: FixturePerson, value: unknown): SpaceList {
    const list = spaceList();
    if (!(fixture.rooms ?? []).some(room => room.managers.includes(person.id))) {
      throw new DeskError(403, { code: "refused", message: "Only a room manager can connect this desk to a workspace." });
    }
    const { space_ids } = objectBody(value, ["space_ids"]);
    if (!Array.isArray(space_ids) || !space_ids.length || space_ids.some(id => typeof id !== "string")) {
      throw invalidRequest("Pick at least one.");
    }
    const unknown = space_ids.find(id => !list.spaces.some(space => space.id === id));
    if (unknown !== undefined) throw invalidRequest(`This desk has no ${list.word} with the id ${String(unknown)}.`);
    for (const id of space_ids) connected.add(id as string);
    return spaceList();
  }

  /** Decision 93: the schedule, made up from the fixture at the stand-in's start. */
  const scheduled = new Map((fixture.schedule?.items ?? []).map(({ in_minutes, ...item }) => [item.id, {
    ...item, at: startedAt + in_minutes * 60_000, version: 1,
  }]));
  const scheduleAnswers = new Map<string, ScheduledItem>();

  function scheduledView(item: NonNullable<ReturnType<typeof scheduled.get>>, actors: ActorMap): ScheduledItem {
    const person = people.get(item.owner);
    return {
      id: item.id, space: item.space, title: item.title, where: item.where, at: new Date(item.at).toISOString(),
      status: item.status === "approved" && item.at <= now() ? "done" : item.status,
      owner: roomActors([item.owner], actors)[0] ?? null, owner_name: person?.display_name ?? null, version: String(item.version),
    };
  }

  /** Decision 95: a made-up item still waiting when its time passes moves to the same time on its next day. */
  function rollSchedule() {
    const day = 24 * 60 * 60_000;
    for (const item of scheduled.values()) {
      if (item.status === "waiting" && item.at <= now()) item.at += Math.ceil((now() - item.at + 1) / day) * day;
    }
  }

  function listSchedule(actors: ActorMap): Schedule {
    if (!fixture.schedule) throw new DeskError(404, { code: "not_found", message: "This desk keeps no schedule." });
    rollSchedule();
    return {
      title: fixture.schedule.title,
      spaces: (fixture.spaces ?? []).map(({ id, label }) => ({ id, label })),
      items: [...scheduled.values()].sort((a, b) => a.at - b.at).map(item => scheduledView(item, actors)),
    };
  }

  /** Decision 93: the owner or a manager of one of the space's rooms may approve or move an item. */
  function actOnScheduled(person: FixturePerson, itemId: string, key: string | null, value: unknown, actors: ActorMap): ScheduledItem {
    const remembered = key ? scheduleAnswers.get(`${person.id}:${key}`) : undefined;
    if (remembered) return remembered;
    const item = fixture.schedule && scheduled.get(itemId);
    if (!item) throw new DeskError(404, { code: "not_found", message: "This item was not found." });
    rollSchedule();
    const { action, version, at } = objectBody(value, ["action", "version", "at"]);
    if (action !== "approve" && action !== "reschedule") throw invalidRequest("Send approve or reschedule.");
    if (typeof version !== "string") throw invalidRequest("Send the item's version.");
    const managers = (fixture.rooms ?? []).filter(room => room.space === item.space).flatMap(room => room.managers);
    if (item.owner !== person.id && !managers.includes(person.id)) {
      throw new DeskError(403, { code: "refused", message: "Only its owner or a manager of its rooms can change this item." });
    }
    if (version !== String(item.version)) throw new DeskError(409, { code: "stale", message: "This item changed. Open the calendar again and retry." });
    if (item.status === "approved" && item.at <= now()) throw invalidRequest("This item already went out.");
    if (action === "approve") {
      if (item.status !== "waiting") throw invalidRequest("This item is already approved.");
      item.status = "approved";
    } else {
      const when = typeof at === "string" ? Date.parse(at) : NaN;
      if (!Number.isFinite(when)) throw invalidRequest("Send the new time.");
      if (when <= now()) throw invalidRequest("Pick a time in the future.");
      item.at = when;
    }
    item.version++;
    const answer = scheduledView(item, actors);
    if (key) scheduleAnswers.set(`${person.id}:${key}`, answer);
    return answer;
  }

  function listRooms(actors: ActorMap): Room[] {
    const all = [...cards.values()];
    const open = (card: DeskCard) => card.state !== "done";
    return (fixture.rooms ?? []).map((room) => {
      const routed = room.kind === "escalations"
        ? all.filter((card) => open(card) && (card.summary.priority === "urgent" || card.escalated))
        : room.kind === "topic" ? all.filter((card) => open(card) && room.cards?.includes(card.summary.id)) : [];
      const held = (card: DeskCard) => Boolean(card.heldReason) || card.state === "held";
      return {
        id: room.id, name: room.name, purpose: room.purpose, kind: room.kind,
        ...(room.space && { space: room.space }),
        members: roomActors([...room.people, ...(joined.get(room.id) ?? [])], actors),
        managers: roomActors(room.managers, actors),
        card_ids: routed.map((card) => card.summary.id),
        ...(room.kind === "report" && { counts: {
          waiting: all.filter((card) => isWaiting(card) && card.state === "waiting" && !held(card)).length,
          urgent: all.filter((card) => isWaiting(card) && !held(card) && card.summary.priority === "urgent").length,
          awaiting_approval: all.filter((card) => card.state === "awaiting_approval").length,
          held: all.filter(held).length,
          done: all.filter((card) => card.state === "done").length,
        } }),
      };
    });
  }

  /** Decision 92: the latest listening spike per war room. */
  const spikes = new Map<string, Signal>();

  /**
   * Decision 92: listening sees a spike. The stand-in makes the war room's crisis
   * card from its fixture, waiting on the first responder, and keeps the signal.
   */
  function fireSpike(warroomId?: string) {
    const room = (fixture.warrooms ?? []).find(entry => warroomId ? entry.id === warroomId : entry.spike);
    if (!room?.spike) throw new DeskError(404, { code: "not_found", message: "This war room has no listening to fire." });
    const number = [...cards.keys()].filter(id => id.startsWith("c-spike-")).length + 1;
    const id = `c-spike-${number}`;
    const at = now();
    const { card, samples, ...seen } = room.spike;
    cards.set(id, deskCard({ ...card, id, group: room.group, waiting_on: room.responders[0], crisis: true, arrived_minutes_ago: 0 }, at));
    const signal: Signal = {
      id: `sig-${number}`, ...seen,
      delta_percent: Math.round((seen.current - seen.baseline) / Math.max(seen.baseline, 1) * 100),
      samples: samples.map(sample => ({ ...sample, at: null })), at: new Date(at).toISOString(),
    };
    spikes.set(room.id, signal);
    return { warroom_id: room.id, signal_id: signal.id, card_id: id };
  }

  /** Decision 86: a war room per fixture entry; a crisis is on while one of its group's crisis cards is open. */
  function listWarRooms(actors: ActorMap): WarRoom[] {
    return (fixture.warrooms ?? []).map((room) => {
      const crisis = [...cards.values()].filter((card) => card.crisis && card.group.id === room.group && card.state !== "done");
      return {
        id: room.id, group: groups.get(room.group)?.label ?? room.group, slug: room.slug,
        crisis: crisis.length > 0, card_ids: crisis.map((card) => card.summary.id),
        responders: roomActors(room.responders, actors), execs: roomActors(room.execs, actors), managers: roomActors(room.managers, actors),
        // 0.16.0: the desk's names for the people listed, so the canvas need not mention them.
        people: [...new Set([...room.responders, ...room.execs, ...room.managers])].flatMap((id) => {
          const person = people.get(id);
          const listed = Object.entries(actors).filter(([actor, owner]) => owner === id && actorPattern.test(actor)).map(([actor]) => actor);
          return person && listed.length ? [{ id: person.id, display_name: person.display_name, actors: listed }] : [];
        }),
        ...(crisis.length && spikes.get(room.id) && { signal: spikes.get(room.id) }),
      };
    });
  }

  function runChecks(group: Group, text: string): CheckResult {
    const results = group.checks.map((id) => {
      const check = checks.get(id);
      if (!check) throw new Error("A fixture group refers to a missing check.");
      const passed = check.kind === "max_length"
        ? [...text].length <= check.limit
        : !check.phrases.some((phrase) => text.toLowerCase().includes(phrase.toLowerCase()));
      return { id, passed, message: passed ? "This check passed." : check.message };
    });
    return { ok: results.every((result) => result.passed), checks: results };
  }

  function write(
    actor: string, person: FixturePerson, id: string, operation: "decisions" | "actions",
    key: string | null, value: unknown,
  ): Receipt {
    const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : [];
    const signature = entries.every(([, field]) => typeof field === "string")
      ? JSON.stringify([id, operation, entries.sort(([a], [b]) => a.localeCompare(b))])
      : null;
    const replay = key === null ? undefined : writes.get(key);
    if (replay?.actor === actor && replay.personId === person.id && replay.signature === signature) {
      return replay.receipt;
    }

    const card = visibleCard(person, id);
    if (key === null || key.length < 8 || key.length > 200) {
      throw invalidRequest("Send an Idempotency-Key between 8 and 200 characters.");
    }
    if (replay) throw invalidRequest("This request key has already been used. Use a new key.");

    const body = operation === "decisions"
      ? objectBody(value, ["version", "choice_id", "text"])
      : objectBody(value, ["version", "action", "reason_id", "receipt_id", "note"]);
    if (typeof body.version !== "string") throw invalidRequest("Send the card version as text.");
    let action: Receipt["action"] = "decide";
    if (operation === "actions") {
      const requested = body.action;
      if (requested !== "hold" && requested !== "skip" && requested !== "escalate" &&
          requested !== "decline" && requested !== "undo") {
        throw invalidRequest("Choose hold, skip, escalate, decline or undo.");
      }
      action = requested;
    }
    if (signature === null) throw invalidRequest("Send field values as text.");
    if (body.version !== card.summary.version) {
      throw new DeskError(409, { code: "stale", message: "This card changed. Open it again and retry." });
    }
    if (action === "undo") return undo(card, person, body.receipt_id, key, actor, signature);
    requireAction(card, person, action);
    const before: Snapshot = {
      state: card.state, waitingOn: card.waitingOn, escalated: card.escalated,
      historyNote: card.historyNote, choices: card.choices, sentBy: card.sentBy,
    };
    let sentBy = card.sentBy;

    let state: CardState = "done";
    let outcome: Receipt["outcome"] = "done";
    let next: FixturePerson | undefined;
    let historyNote = card.historyNote;
    let choices = card.choices;
    let summary: string;
    // Decision 83: the person's own words. The desk keeps them; it never writes them.
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (Object.hasOwn(body, "note") && (!note || note.length > 1000)) throw invalidRequest("Write a note of up to 1,000 characters.");
    /** A reason from the card's list for this action, when it lists any. */
    const pickReason = (list: Card["escalation_reasons"], what: string) => {
      if (!list.length) return undefined;
      const reason = list.find(({ id }) => id === body.reason_id);
      if (!reason) throw new DeskError(422, { code: "invalid_reason", message: `Choose a reason to ${what} from the card's list.` });
      return reason;
    };
    if (action === "decide") {
      let choice: Card["choices"][number];
      if (typeof body.choice_id === "string" && !Object.hasOwn(body, "text")) {
        const drafted = card.choices.find(({ id }) => id === body.choice_id);
        if (!drafted) throw invalidRequest("Pick one of the choices shown on the card.");
        choice = drafted;
      } else if (typeof body.text === "string" && body.text.length && !Object.hasOwn(body, "choice_id")) {
        requireAction(card, person, "edit");
        const result = runChecks(card.group, body.text);
        if (!result.ok) {
          throw new DeskError(422, {
            code: "checks_failed",
            message: "Revise the wording and try again. See the check results for details.",
            checks: result.checks,
          });
        }
        choice = { id: "edited", label: "Edited wording", text: body.text };
      } else {
        throw invalidRequest("Send one drafted choice or enter your own wording.");
      }
      summary = typeof body.text === "string" ? "approved the edit" : "approved the choice";
      if (card.group.second_approval && !card.group.approvers.includes(person.id)) {
        next = people.get(card.group.approvers[0]);
        if (!next) throw new Error("A fixture group is missing its first approver.");
        state = outcome = "awaiting_approval";
        summary = "sent the decision for approval";
        historyNote = `${person.display_name} ${summary}.`;
        choices = [choice];
        sentBy = person.id;
      }
    } else {
      switch (action) {
        case "hold":
          if (card.group.hold_note_required && !note) throw invalidRequest("Say why you're holding this card.");
          state = outcome = "held";
          summary = "held the card";
          if (note) historyNote = `${person.display_name} held the card: ${note}`;
          break;
        case "skip": {
          const reason = pickReason(card.group.skip_reasons, "skip");
          outcome = "skipped";
          summary = `skipped the card${reason ? ` (${reason.label})` : ""}`;
          break;
        }
        case "decline": {
          const reason = pickReason(card.group.decline_reasons, "decline");
          next = sentBy ? people.get(sentBy) : undefined;
          if (!next) throw new Error("A declined card has no sender.");
          state = "waiting";
          outcome = "declined";
          summary = `declined the decision${reason ? ` (${reason.label})` : ""}`;
          historyNote = `${person.display_name} ${summary}. Choose again.${note ? ` "${note}"` : ""}`;
          choices = card.drafted;
          sentBy = null;
          break;
        }
        case "escalate": {
          const reason = card.group.escalation_reasons.find(({ id }) => id === body.reason_id);
          if (!reason) {
            throw new DeskError(422, {
              code: "invalid_reason",
              message: "Choose an escalation reason shown on the card.",
            });
          }
          next = people.get(reason.to);
          if (!next) throw new Error("A fixture escalation reason refers to a missing person.");
          state = card.state;
          outcome = "escalated";
          summary = `escalated the card (${reason.label})`;
          historyNote = `${person.display_name} ${summary}.`;
          break;
        }
      }
    }

    const at = new Date(now()).toISOString();
    const receipt: Receipt = {
      id: newId(),
      card_id: id,
      action,
      outcome,
      actor: view(person),
      at,
      summary: `${person.display_name} ${summary} · ${at.slice(11, 16)}`,
      next: next ? view(next) : null,
      // Decision 83: an escalation or a decline has no undo window on this desk.
      ...(action !== "escalate" && action !== "decline" && { undo_until: new Date(now() + UNDO_MINUTES * 60_000).toISOString() }),
    };
    // Decision 82: a finished card that answers a chat thread says what to send there.
    if (action === "decide" && outcome === "done" && card.replyTo) {
      const chosen = typeof body.text === "string" ? body.text : choices.find(({ id }) => id === body.choice_id)?.text ?? choices[0]?.text;
      if (chosen) receipt.reply = { ...card.replyTo, text: chosen };
    }
    card.summary.version = String(Number(card.summary.version) + 1);
    card.waitingOn = next?.id ?? null;
    card.escalated = action === "escalate";
    card.state = state;
    card.choices = choices;
    card.historyNote = historyNote;
    card.sentBy = sentBy;
    card.claim = null;
    card.before.set(receipt.id, before);
    card.receipts.push(receipt);
    writes.set(key, { actor, personId: person.id, signature, receipt });
    return receipt;
  }

  /** Put the card back as it was before the person's own last action, within its undo window. */
  function undo(card: DeskCard, person: FixturePerson, receiptId: unknown, key: string, actor: string, signature: string): Receipt {
    const last = card.receipts.at(-1);
    const before = last && card.before.get(last.id);
    if (typeof receiptId !== "string" || !last || last.id !== receiptId || !before ||
        last.actor.id !== person.id || !last.undo_until || Date.parse(last.undo_until) <= now()) {
      throw invalidRequest("This can no longer be undone.");
    }
    Object.assign(card, before, { claim: null });
    card.summary.version = String(Number(card.summary.version) + 1);
    const next = card.waitingOn ? people.get(card.waitingOn) : undefined;
    const at = new Date(now()).toISOString();
    const receipt: Receipt = {
      id: newId(),
      card_id: card.summary.id,
      action: "undo",
      outcome: "undone",
      actor: view(person),
      at,
      summary: `${person.display_name} undid their last action · ${at.slice(11, 16)}`,
      next: next ? view(next) : null,
    };
    card.receipts.push(receipt);
    writes.set(key, { actor, personId: person.id, signature, receipt });
    return receipt;
  }

  /**
   * Decision 83: a claim or release may carry the version the person saw and a key.
   * A repeated key from the same person changes nothing and returns the card as it is.
   */
  function claimRequest(person: FixturePerson, id: string, operation: "claim" | "release", key: string | null | undefined, value: unknown) {
    const card = visibleCard(person, id);
    if (key !== null && key !== undefined) {
      if (key.length < 8 || key.length > 200) throw invalidRequest("Send an Idempotency-Key between 8 and 200 characters.");
      const seen = claimKeys.get(key);
      if (seen) {
        if (seen !== `${person.id}:${operation}:${id}`) throw invalidRequest("This request key has already been used. Use a new key.");
        return true;
      }
    }
    if (value !== undefined && value !== null) {
      const { version } = objectBody(value, ["version"]);
      if (version !== undefined && typeof version !== "string") throw invalidRequest("Send the card version as text.");
      if (typeof version === "string" && version !== card.summary.version) {
        throw new DeskError(409, { code: "stale", message: "This card changed. Open it again and retry." });
      }
    }
    if (key) claimKeys.set(key, `${person.id}:${operation}:${id}`);
    return false;
  }

  /** Claim the card for this person, or renew their claim (decision 75). */
  function claim(person: FixturePerson, id: string, key?: string | null, value?: unknown) {
    if (claimRequest(person, id, "claim", key, value)) return getCard(person, id);
    const card = visibleCard(person, id);
    const actions = allowed(card, person, now());
    if (!actions.includes("claim") && !actions.includes("release")) requireAction(card, person, "claim");
    card.claim = { personId: person.id, until: now() + CLAIM_MINUTES * 60_000 };
    card.summary.version = String(Number(card.summary.version) + 1);
    return getCard(person, id);
  }

  /** Release this person's claim. Releasing a card nobody holds changes nothing. */
  function release(person: FixturePerson, id: string, key?: string | null, value?: unknown) {
    if (claimRequest(person, id, "release", key, value)) return getCard(person, id);
    const card = visibleCard(person, id);
    const holder = claimHolder(card, now());
    if (holder && holder !== person.id) requireAction(card, person, "release");
    if (holder === person.id) {
      card.claim = null;
      card.summary.version = String(Number(card.summary.version) + 1);
    }
    return getCard(person, id);
  }

  /** A request key used once: the same caller and body get the first result again. */
  function proposal(key: string | null, actor: string, person: FixturePerson, signature: string) {
    if (key === null || key.length < 8 || key.length > 200) {
      throw invalidRequest("Send an Idempotency-Key between 8 and 200 characters.");
    }
    const replay = proposals.get(key) ?? (writes.has(key) ? { actor: "", personId: "", signature: "", cardId: "" } : undefined);
    if (!replay) return undefined;
    if (replay.actor === actor && replay.personId === person.id && replay.signature === signature) return replay.cardId;
    throw invalidRequest("This request key has already been used. Use a new key.");
  }

  function checked(group: Group, text: string) {
    const result = runChecks(group, text);
    if (!result.ok) {
      throw new DeskError(422, {
        code: "checks_failed",
        message: "Revise the wording and try again. See the check results for details.",
        checks: result.checks,
      });
    }
  }

  const place = (value: unknown): ChatPlace => {
    const { channel, thread_ts: threadTs } = objectBody(value, ["channel", "thread_ts"]);
    if (typeof channel !== "string" || !/^[A-Z0-9]+$/.test(channel) || typeof threadTs !== "string" || !/^\d+\.\d+$/.test(threadTs)) {
      throw invalidRequest("Send the chat thread as a channel id and the thread's root message ts.");
    }
    return { channel, thread_ts: threadTs };
  };

  /**
   * Decision 82: a person proposes a reply to a chat thread. The desk checks it and
   * files a card: the proposer decides it if they may decide drafts, else the first decider.
   */
  function proposeDraft(actor: string, person: FixturePerson, key: string | null, value: unknown): Card {
    const drafts = fixture.drafts;
    if (!drafts) throw new DeskError(404, { code: "not_found", message: "This desk takes no drafts." });
    const body = objectBody(value, ["text", "reply_to", "conversation"]);
    if (typeof body.text !== "string" || !body.text.trim()) throw invalidRequest("Write the reply to propose.");
    const replyTo = place(body.reply_to);
    const conversation = body.conversation === undefined ? [] : body.conversation;
    if (!Array.isArray(conversation) || conversation.length > 50 ||
        conversation.some((message) => !message || typeof message !== "object" || typeof (message as { text?: unknown }).text !== "string")) {
      throw invalidRequest("Send the conversation as up to 50 messages, each with its text.");
    }
    const signature = JSON.stringify(["drafts", body.text, replyTo]);
    const known = proposal(key, actor, person, signature);
    if (known) return getCard(person, known);
    const group = groups.get(drafts.group);
    if (!group) throw new Error("The fixture's drafts refer to a missing group.");
    checked(group, body.text);
    const last = conversation.at(-1) as { author?: unknown; text: string; at?: unknown } | undefined;
    const id = `d-${[...cards.keys()].filter((cardId) => cardId.startsWith("d-")).length + 1}`;
    const at = now();
    const choice = { id: "draft", label: `Drafted by ${person.display_name}`, text: body.text };
    cards.set(id, {
      summary: {
        id, title: drafts.title, group: group.label, priority: "normal", version: "1",
        due_at: new Date(at + drafts.due_in_minutes * 60_000).toISOString(),
      },
      group,
      state: "waiting",
      item: {
        text: last?.text.trim() ? last.text : "A chat thread",
        author: typeof last?.author === "string" ? last.author : null,
        at: typeof last?.at === "string" ? last.at : null,
      },
      why: drafts.why,
      choices: [choice],
      waitingOn: group.deciders.includes(person.id) ? person.id : group.deciders[0],
      escalated: false,
      historyNote: `${person.display_name} drafted this reply.`,
      receipts: [],
      heldReason: null,
      claim: null,
      sentBy: null,
      drafted: [choice],
      before: new Map(),
      replyTo,
      crisis: false,
    });
    proposals.set(key!, { actor, personId: person.id, signature, cardId: id });
    return getCard(person, id);
  }

  /** Decision 82: anyone who may see a waiting card suggests wording; the deciders still pick. */
  function suggestEdit(actor: string, person: FixturePerson, id: string, key: string | null, value: unknown): Card {
    const card = visibleCard(person, id);
    const body = objectBody(value, ["version", "text"]);
    if (typeof body.version !== "string" || typeof body.text !== "string" || !body.text.trim()) {
      throw invalidRequest("Send the card version and the wording to suggest.");
    }
    const signature = JSON.stringify(["suggestions", id, body.version, body.text]);
    if (proposal(key, actor, person, signature)) return getCard(person, id);
    if (body.version !== card.summary.version) {
      throw new DeskError(409, { code: "stale", message: "This card changed. Open it again and retry." });
    }
    if (card.heldReason || !isWaiting(card)) {
      throw new DeskError(403, { code: "refused", message: "This card takes no suggestions now." });
    }
    checked(card.group, body.text);
    const number = card.choices.filter(({ id: choiceId }) => choiceId.startsWith("s-")).length + 1;
    card.choices = [...card.choices, {
      id: `s-${number}`, label: `Suggested by ${person.display_name}`, text: body.text, suggested_by: view(person),
    }];
    card.summary.version = String(Number(card.summary.version) + 1);
    proposals.set(key!, { actor, personId: person.id, signature, cardId: id });
    return getCard(person, id);
  }

  /** Decision 91: when a card's final decision was made, if it has one. */
  function decidedAt(card: DeskCard) {
    if (card.state !== "done") return undefined;
    const decided = card.receipts.findLast(receipt => receipt.action === "decide" && receipt.outcome === "done");
    return decided ? Date.parse(decided.at) : undefined;
  }

  /**
   * Decision 91: made-up results, the same every time for a card, once the
   * decision has been out for a while. Nothing here is measured.
   */
  function getCardResults(person: FixturePerson, id: string): CardResult {
    const card = visibleCard(person, id);
    const decided = decidedAt(card);
    const ready = decided === undefined ? undefined : decided + resultsAfterMinutes * 60_000;
    if (ready === undefined || now() < ready) throw new DeskError(404, { code: "not_found", message: "No results for this card yet." });
    const seed = [...id].reduce((sum, character) => (sum * 31 + character.charCodeAt(0)) % 100_003, 7);
    const reach = 1_200 + (seed % 9_000);
    const engagement = Math.round(reach * (0.02 + (seed % 60) / 1_000));
    const sentiment = card.crisis ? "mixed" : (["positive", "positive", "mixed"] as const)[seed % 3];
    return {
      card_id: id, at: new Date(ready).toISOString(), reach, engagement, sentiment,
      summary: `Seen by ${reach.toLocaleString("en-US")} people; ${engagement.toLocaleString("en-US")} engaged. Mostly ${sentiment}.`,
      link: cardLink(id) ?? null,
    };
  }

  function getCard(person: FixturePerson, id: string): Card {
    const card = visibleCard(person, id);
    const at = now();
    const holder = claimHolder(card, at);
    const claimedBy = holder && card.claim ? people.get(holder) : undefined;
    return {
      ...card.summary,
      state: card.state,
      item: card.item,
      why: card.why,
      choices: card.choices,
      allowed: allowed(card, person, at),
      escalation_reasons: card.group.escalation_reasons.map(({ id, label }) => ({ id, label })),
      skip_reasons: card.group.skip_reasons,
      decline_reasons: card.group.decline_reasons,
      hold_note_required: card.group.hold_note_required,
      history_note: card.historyNote,
      ...(card.waitingOn && people.get(card.waitingOn) && { waiting_on: view(people.get(card.waitingOn)!) }),
      ...(card.replyTo && { reply_to: card.replyTo }),
      ...(card.crisis && { crisis: true }),
      ...(cardLink(id) && { link: cardLink(id) }),
      ...(claimedBy && card.claim && {
        claimed_by: { person: view(claimedBy), until: new Date(card.claim.until).toISOString() },
      }),
    };
  }

  return {
    identify(actor: string, actors: ActorMap) {
      const person = actorPattern.test(actor) && Object.hasOwn(actors, actor)
        ? people.get(actors[actor])
        : undefined;
      if (!person) {
        throw new DeskError(403, {
          code: "unknown_actor",
          message: "The desk does not know who you are. Ask the desk administrator to map your identity.",
        });
      }
      return person;
    },
    listDigests,
    listRooms,
    listSpaces: spaceList,
    connectSpaces,
    requestRoomJoin,
    listWarRooms,
    fireSpike,
    listSchedule,
    actOnScheduled,
    /** Decision 87: the executives, as chat actors. */
    listExecs: (actors: ActorMap) => roomActors(fixture.execs ?? [], actors),
    listWaiting,
    getCard,
    getCardResults,
    /** Decision 91: when the made-up results for a card are in, if it was just decided. */
    resultsDueAt(id: string) {
      const card = cards.get(id);
      const decided = card ? decidedAt(card) : undefined;
      return decided === undefined ? undefined : decided + resultsAfterMinutes * 60_000;
    },
    claim,
    release,
    /** Decision 76: a card's current version, for the change event. Undefined for an unknown card. */
    cardVersion(id: string) {
      return cards.get(id)?.summary.version;
    },
    /** Map P12: every receipt this person may see, at or after `since`, oldest first. */
    listReceipts(person: FixturePerson, since: string | null) {
      const from = since ? Date.parse(since) : NaN;
      if (Number.isNaN(from)) throw invalidRequest("Send `since` as a date-time.");
      return [...cards.keys()].flatMap((id) => {
        try {
          return visibleCard(person, id).receipts;
        } catch {
          return [];
        }
      }).filter((receipt) => Date.parse(receipt.at) >= from)
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    },
    /** Map P13: the card a shared link names, if this person may see it. */
    resolveLink(person: FixturePerson, link: string | null) {
      let url: URL;
      try {
        url = new URL(link ?? "");
      } catch {
        throw notFound();
      }
      if (!base || url.origin !== base.origin || !url.pathname.startsWith(pagePrefix)) throw notFound();
      const id = decodeURIComponent(url.pathname.slice(pagePrefix.length));
      return { card_id: visibleCard(person, id).summary.id };
    },
    checkEdit(person: FixturePerson, id: string, value: unknown) {
      const card = visibleCard(person, id);
      requireAction(card, person, "edit");
      const { text } = objectBody(value, ["text"]);
      if (typeof text !== "string" || !text.length) throw invalidRequest("Enter wording to check.");
      return runChecks(card.group, text);
    },
    write,
    proposeDraft,
    suggestEdit,
    listActivity(person: FixturePerson, id: string) {
      return visibleCard(person, id).receipts;
    },
  };
}
