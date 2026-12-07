/**
 * The desk client for the button lane (clicks and the digest), where no model
 * runs. The conversation lane reaches the same desk through
 * `agent/connections/desk.ts`. Both send the same actor and the same
 * credential, so the desk can't tell the lanes apart.
 */
import { ACTOR_HEADER } from "./actor.ts";
import { deskToken, deskUrl } from "./config.ts";
import type { Card, CardSummary, CheckResult, Digest, Problem, Receipt, Room, WarRoom, JoinAnswer, SpaceList, CardResult, Schedule, ScheduleAction, ScheduledItem } from "./desk-types.ts";

/** A refusal or failure the desk reported. `problem.message` is safe to show the person. */
export class DeskProblem extends Error {
  readonly status: number;
  readonly problem: Problem;

  constructor(status: number, problem: Problem) {
    super(problem.message);
    this.status = status;
    this.problem = problem;
    this.name = "DeskProblem";
  }
}

interface Call {
  method: "GET" | "POST";
  path: string;
  actor?: string;
  body?: unknown;
  idempotencyKey?: string;
}

async function call<T>({ method, path, actor, body, idempotencyKey }: Call): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${deskToken()}` };
  if (actor) headers[ACTOR_HEADER] = actor;
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  // Relative to the desk's address, so a desk can live under a path prefix.
  const base = deskUrl().replace(/\/?$/, "/");
  const response = await fetch(new URL(path.replace(/^\//, ""), base), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const problem =
      payload && typeof payload === "object" && "code" in payload && "message" in payload
        ? (payload as Problem)
        : ({ code: "invalid_request", message: "The desk did not answer as expected." } as Problem);
    throw new DeskProblem(response.status, problem);
  }
  return payload as T;
}

const card = (cardId: string) => `/v1/cards/${encodeURIComponent(cardId)}`;

export const desk = {
  /** Service-level: who has cards waiting. No actor. */
  listDigests: () => call<{ digests: Digest[] }>({ method: "GET", path: "/v1/digests" }),

  /** Service-level and optional (decision 80): the desk's rooms. No actor. */
  listRooms: () => call<{ rooms: Room[] }>({ method: "GET", path: "/v1/rooms" }),

  /** Service-level and optional (decision 86): groups the desk would run a war room for. No actor. */
  listWarRooms: () => call<{ warrooms: WarRoom[] }>({ method: "GET", path: "/v1/warrooms" }),

  /** Service-level and optional (decision 87): who gets the executive brief. No actor. */
  listExecs: () => call<{ execs: string[] }>({ method: "GET", path: "/v1/execs" }),

  /** Optional (decision 88): ask to join a room. The desk decides. */
  requestRoomJoin: (actor: string, roomId: string, idempotencyKey: string) =>
    call<JoinAnswer>({ method: "POST", path: `/v1/rooms/${encodeURIComponent(roomId)}/joins`, actor, idempotencyKey }),

  /** Optional (decision 90): the spaces this person may connect, in the desk's own word. */
  listSpaces: (actor: string) => call<SpaceList>({ method: "GET", path: "/v1/spaces", actor }),

  /** Optional (decision 90): connect spaces to this chat workspace. The desk decides who may. */
  connectSpaces: (actor: string, spaceIds: string[], idempotencyKey: string) =>
    call<SpaceList>({ method: "POST", path: "/v1/spaces/connections", actor, body: { space_ids: spaceIds }, idempotencyKey }),

  /** Service-level and optional (decision 93): what the desk has scheduled, by space. No actor. */
  listSchedule: () => call<Schedule>({ method: "GET", path: "/v1/schedule" }),

  /** Optional (decision 93): approve or move a scheduled item. The desk decides who may. */
  actOnScheduled: (actor: string, itemId: string, body: ScheduleAction, idempotencyKey: string) =>
    call<ScheduledItem>({ method: "POST", path: `/v1/schedule/${encodeURIComponent(itemId)}/actions`, actor, body, idempotencyKey }),

  listWaiting: (actor: string) =>
    call<{ cards: CardSummary[] }>({ method: "GET", path: "/v1/waiting", actor }),

  getCard: (actor: string, cardId: string) => call<Card>({ method: "GET", path: card(cardId), actor }),

  checkEdit: (actor: string, cardId: string, text: string) =>
    call<CheckResult>({ method: "POST", path: `${card(cardId)}/checks`, actor, body: { text } }),

  decideCard: (
    actor: string,
    cardId: string,
    decision: { version: string } & ({ choice_id: string } | { text: string }),
    idempotencyKey: string,
  ) =>
    call<Receipt>({
      method: "POST",
      path: `${card(cardId)}/decisions`,
      actor,
      body: decision,
      idempotencyKey,
    }),

  actOnCard: (
    actor: string,
    cardId: string,
    action: {
      version: string; action: "hold" | "skip" | "escalate" | "decline" | "undo";
      reason_id?: string; receipt_id?: string; note?: string;
    },
    idempotencyKey: string,
  ) =>
    call<Receipt>({
      method: "POST",
      path: `${card(cardId)}/actions`,
      actor,
      body: action,
      idempotencyKey,
    }),

  /**
   * Decision 75: start working on a card, or renew the claim. Returns the card with its new version.
   * Decision 83: the version the person saw and a key make a retry safe; both are optional.
   */
  claimCard: (actor: string, cardId: string, { version, idempotencyKey }: { version?: string; idempotencyKey?: string } = {}) =>
    call<Card>({ method: "POST", path: `${card(cardId)}/claim`, actor, idempotencyKey, ...(version && { body: { version } }) }),

  /** Decision 75: stop working on a card. */
  releaseCard: (actor: string, cardId: string, { version, idempotencyKey }: { version?: string; idempotencyKey?: string } = {}) =>
    call<Card>({ method: "POST", path: `${card(cardId)}/release`, actor, idempotencyKey, ...(version && { body: { version } }) }),

  /** Optional (decision 91): how a decided card landed. 404 until there are results. */
  getCardResults: (actor: string, cardId: string) => call<CardResult>({ method: "GET", path: `${card(cardId)}/results`, actor }),

  listActivity: (actor: string, cardId: string) =>
    call<{ receipts: Receipt[] }>({ method: "GET", path: `${card(cardId)}/activity`, actor }),

  /** Receipts on cards the person can see, since a time, oldest first. */
  listReceipts: (actor: string, since: Date) =>
    call<{ receipts: Receipt[] }>({
      method: "GET",
      path: `/v1/receipts?since=${encodeURIComponent(since.toISOString())}`,
      actor,
    }),

  /** The card a source-system link names, if the person can see it. */
  resolveLink: (actor: string, url: string) =>
    call<{ card_id: string }>({ method: "GET", path: `/v1/links?url=${encodeURIComponent(url)}`, actor }),
};
