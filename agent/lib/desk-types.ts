// Generated from contract/desk.openapi.json by pnpm run generate.

export type Digest = {
  "actor": string;
  "waiting": number;
  "urgent": number;
  "oldest_due_at"?: string | null;
  "display_name"?: string;
};

export type Person = {
  "id": string;
  "display_name": string;
  "actors"?: Array<string>;
};

export type CardSummary = {
  "id": string;
  "title": string;
  "group": string;
  "details"?: Array<{
    "name": string;
    "value": string;
  }>;
  "priority": "urgent" | "normal";
  "due_at"?: string | null;
  "version": string;
  "held_reason"?: string | null;
};

export type Card = {
  "id": string;
  "title": string;
  "group": string;
  "details"?: Array<{
    "name": string;
    "value": string;
  }>;
  "priority": "urgent" | "normal";
  "due_at"?: string | null;
  "version": string;
  "held_reason"?: string | null;
  "state": "waiting" | "awaiting_approval" | "held" | "done";
  "item": {
    "text": string;
    "author"?: string | null;
    "at"?: string | null;
    "link"?: string | null;
  };
  "why": string;
  "choices": Array<{
    "id": string;
    "label"?: string | null;
    "text": string;
    "suggested_by"?: Person | null;
  }>;
  "allowed": Array<"decide" | "edit" | "hold" | "skip" | "escalate" | "claim" | "release" | "decline">;
  "escalation_reasons": Array<{
    "id": string;
    "label": string;
  }>;
  "skip_reasons"?: Array<Reason>;
  "decline_reasons"?: Array<Reason>;
  "hold_note_required"?: boolean;
  "history_note"?: string | null;
  "link"?: string | null;
  "claimed_by"?: Claim | null;
  "reply_to"?: ChatPlace | null;
  "waiting_on"?: Person | null;
  "crisis"?: boolean;
};

export type CheckResult = {
  "ok": boolean;
  "checks": Array<{
    "id": string;
    "passed": boolean;
    "message": string;
  }>;
};

export type DecisionRequest = {
  "version": string;
  "choice_id": string;
  "text"?: never;
} | {
  "version": string;
  "choice_id"?: never;
  "text": string;
};

export type ActionRequest = {
  "version": string;
  "action": "hold" | "skip" | "escalate" | "decline" | "undo";
  "reason_id"?: string;
  "receipt_id"?: string;
  "note"?: string;
};

export type Receipt = {
  "id": string;
  "card_id": string;
  "action": "decide" | "hold" | "skip" | "escalate" | "decline" | "undo";
  "outcome": "done" | "awaiting_approval" | "held" | "skipped" | "escalated" | "declined" | "undone";
  "actor": Person;
  "at": string;
  "summary": string;
  "next"?: Person | null;
  "recipients"?: Array<Person>;
  "undo_until"?: string | null;
  "reply"?: {
    "channel": string;
    "thread_ts": string;
    "text": string;
  } | null;
};

export type Problem = {
  "code": "unauthorized" | "unknown_actor" | "refused" | "not_found" | "stale" | "checks_failed" | "invalid_reason" | "invalid_request";
  "message": string;
  "checks"?: Array<Record<string, unknown>>;
};

export type Claim = {
  "person": Person;
  "until": string;
};

export type CardChanged = {
  "id": string;
  "type": "card.changed";
  "card_id": string;
  "version": string;
  "at": string;
};

export type Room = {
  "id": string;
  "name": string;
  "purpose": string;
  "kind": "topic" | "escalations" | "report";
  "members": Array<string>;
  "managers": Array<string>;
  "card_ids": Array<string>;
  "counts"?: {
    "waiting": number;
    "urgent": number;
    "awaiting_approval": number;
    "held": number;
    "done": number;
  };
  "space"?: string;
};

export type ChatPlace = {
  "channel": string;
  "thread_ts": string;
};

export type ConversationMessage = {
  "author"?: string | null;
  "text": string;
  "at"?: string | null;
};

export type DraftRequest = {
  "text": string;
  "reply_to": ChatPlace;
  "conversation"?: Array<ConversationMessage>;
};

export type SuggestionRequest = {
  "version": string;
  "text": string;
};

export type Reason = {
  "id": string;
  "label": string;
};

export type ClaimRequest = {
  "version"?: string;
};

export type WarRoom = {
  "id": string;
  "group": string;
  "slug": string;
  "crisis": boolean;
  "card_ids": Array<string>;
  "responders": Array<string>;
  "execs": Array<string>;
  "managers": Array<string>;
  "signal"?: Signal;
  "people"?: Array<Person>;
};

export type JoinAnswer = {
  "outcome": "approved" | "pending";
  "message"?: string | null;
};

export type Space = {
  "id": string;
  "label": string;
  "detail"?: string | null;
  "connected": boolean;
};

export type SpaceList = {
  "word": string;
  "spaces": Array<Space>;
};

export type CardResult = {
  "card_id": string;
  "at": string;
  "reach": number;
  "engagement": number;
  "sentiment": "positive" | "mixed" | "negative";
  "summary"?: string | null;
  "link"?: string | null;
};

export type CardResultsReady = {
  "id": string;
  "type": "card.results";
  "card_id": string;
  "at": string;
};

export type Signal = {
  "id": string;
  "label": string;
  "metric": string;
  "window_minutes": number;
  "baseline": number;
  "current": number;
  "delta_percent": number;
  "series": Array<number>;
  "samples": Array<SignalSample>;
  "at": string;
};

export type SignalSample = {
  "author": string;
  "text": string;
  "at"?: string | null;
};

export type ListeningSpike = {
  "id": string;
  "type": "listening.spike";
  "warroom_id": string;
  "at": string;
};

export type Schedule = {
  "title": string;
  "spaces": Array<ScheduleSpace>;
  "items": Array<ScheduledItem>;
};

export type ScheduleSpace = {
  "id": string;
  "label": string;
};

export type ScheduledItem = {
  "id": string;
  "space": string;
  "title": string;
  "where": string;
  "at": string;
  "status": "waiting" | "approved" | "done";
  "owner": string | null;
  "owner_name"?: string | null;
  "version": string;
};

export type ScheduleAction = {
  "action": "approve" | "reschedule";
  "version": string;
  "at"?: string;
};

export type ProblemCode = Problem["code"];
export type Priority = CardSummary["priority"];
export type CardState = Card["state"];
export type AllowedAction = Card["allowed"][number];
