import { randomUUID } from "node:crypto";
import type {
  AllowedAction, Card, CardState, CardSummary, CheckResult, Digest, Person, Problem, Receipt,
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
};

export type Fixture = {
  desk: { id: string; label: string; group_word: string };
  people: FixturePerson[];
  checks: Check[];
  groups: Group[];
  cards: (Pick<Card, "id" | "title" | "priority" | "item" | "why" | "choices" | "details"> & {
    group: string;
    waiting_on: string;
    due_in_minutes: number;
    arrived_minutes_ago?: number;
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
};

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

function personView({ id, display_name }: Person): Person {
  return { id, display_name };
}

function isWaiting(card: DeskCard) {
  return card.state === "waiting" || card.state === "awaiting_approval";
}

function allowed(card: DeskCard, person: FixturePerson): AllowedAction[] {
  if (!isWaiting(card) || card.waitingOn !== person.id) return [];
  if (!card.group.deciders.includes(person.id)) {
    return card.escalated ? ["decide", "hold", "skip"] : [];
  }
  const actions: AllowedAction[] = ["decide", "edit", "hold", "skip"];
  if (card.group.escalation_reasons.length) actions.push("escalate");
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
};

/** The stand-in's card page path. Only the desk knows this format; Steve asks `resolveLink`. */
export const CARD_PAGE_PATH = "/desk/cards/";

export function createDesk(fixture: Fixture, now: () => number = Date.now, { publicUrl, newId = randomUUID }: DeskOptions = {}) {
  const base = publicUrl ? new URL(publicUrl) : undefined;
  // Card pages sit under the public address's own path, so a hosted desk can live under a prefix.
  const pagePrefix = (base?.pathname.replace(/\/?$/, "") ?? "") + CARD_PAGE_PATH;
  const cardLink = (id: string) => base ? new URL(pagePrefix + encodeURIComponent(id), base).href : undefined;
  const people = new Map(fixture.people.map((person) => [person.id, person]));
  const groups = new Map(fixture.groups.map((group) => [group.id, group]));
  const checks = new Map(fixture.checks.map((check) => [check.id, check]));
  const startedAt = now();
  const cards = new Map<string, DeskCard>(fixture.cards.map((card) => {
    const group = groups.get(card.group);
    if (!group) throw new Error("A fixture card refers to a missing group.");
    const { text, author, at, link } = card.item;
    return [card.id, {
      summary: {
        id: card.id,
        title: card.title,
        group: group.label,
        ...(card.details?.length && { details: card.details.map(({ name, value }) => ({ name, value })) }),
        priority: card.priority,
        version: "1",
        due_at: new Date(startedAt + card.due_in_minutes * 60_000).toISOString(),
      },
      group,
      state: "waiting",
      item: {
        text, author, link,
        at: at ?? (card.arrived_minutes_ago === undefined ? undefined
          : new Date(startedAt - card.arrived_minutes_ago * 60_000).toISOString()),
      },
      why: card.why,
      choices: card.choices.map(({ id, label, text }) => ({ id, label, text })),
      waitingOn: card.waiting_on,
      escalated: false,
      historyNote: null,
      receipts: [],
    }];
  }));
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
    if (allowed(card, person).includes(action)) return;
    const assigned = card.waitingOn ? people.get(card.waitingOn) : undefined;
    let message = "Only an assigned decider can take that action while the card is waiting.";
    if (assigned && assigned.id !== person.id) {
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
      const waiting = listWaiting(person);
      if (waiting.length) {
        digests.push({
          actor,
          waiting: waiting.length,
          urgent: waiting.filter((card) => card.priority === "urgent").length,
          oldest_due_at: waiting.reduce((earliest, card) =>
            card.due_at < earliest ? card.due_at : earliest, waiting[0].due_at),
        });
      }
    }
    return digests;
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
      : objectBody(value, ["version", "action", "reason_id"]);
    if (typeof body.version !== "string") throw invalidRequest("Send the card version as text.");
    let action: Receipt["action"] = "decide";
    if (operation === "actions") {
      const requested = body.action;
      if (requested !== "hold" && requested !== "skip" && requested !== "escalate") {
        throw invalidRequest("Choose hold, skip, or escalate.");
      }
      action = requested;
    }
    if (signature === null) throw invalidRequest("Send field values as text.");
    if (body.version !== card.summary.version) {
      throw new DeskError(409, { code: "stale", message: "This card changed. Open it again and retry." });
    }
    requireAction(card, person, action);

    let state: CardState = "done";
    let outcome: Receipt["outcome"] = "done";
    let next: FixturePerson | undefined;
    let historyNote = card.historyNote;
    let choices = card.choices;
    let summary: string;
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
      }
    } else {
      switch (action) {
        case "hold":
          state = outcome = "held";
          summary = "held the card";
          break;
        case "skip":
          outcome = "skipped";
          summary = "skipped the card";
          break;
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
      actor: personView(person),
      at,
      summary: `${person.display_name} ${summary} · ${at.slice(11, 16)}`,
      next: next ? personView(next) : null,
    };
    card.summary.version = String(Number(card.summary.version) + 1);
    card.waitingOn = next?.id ?? null;
    card.escalated = action === "escalate";
    card.state = state;
    card.choices = choices;
    card.historyNote = historyNote;
    card.receipts.push(receipt);
    writes.set(key, { actor, personId: person.id, signature, receipt });
    return receipt;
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
    listWaiting,
    getCard(person: FixturePerson, id: string): Card {
      const card = visibleCard(person, id);
      return {
        ...card.summary,
        state: card.state,
        item: card.item,
        why: card.why,
        choices: card.choices,
        allowed: allowed(card, person),
        escalation_reasons: card.group.escalation_reasons.map(({ id, label }) => ({ id, label })),
        history_note: card.historyNote,
        ...(cardLink(id) && { link: cardLink(id) }),
      };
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
    listActivity(person: FixturePerson, id: string) {
      return visibleCard(person, id).receipts;
    },
  };
}
