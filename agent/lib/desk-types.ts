// Generated from contract/desk.openapi.json by pnpm run generate.

export type Digest = {
  "actor": string;
  "waiting": number;
  "urgent": number;
  "oldest_due_at"?: string | null;
};

export type Person = {
  "id": string;
  "display_name": string;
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
  }>;
  "allowed": Array<"decide" | "edit" | "hold" | "skip" | "escalate">;
  "escalation_reasons": Array<{
    "id": string;
    "label": string;
  }>;
  "history_note"?: string | null;
  "link"?: string | null;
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
  "action": "hold" | "skip" | "escalate";
  "reason_id"?: string;
};

export type Receipt = {
  "id": string;
  "card_id": string;
  "action": "decide" | "hold" | "skip" | "escalate";
  "outcome": "done" | "awaiting_approval" | "held" | "skipped" | "escalated";
  "actor": Person;
  "at": string;
  "summary": string;
  "next"?: Person | null;
};

export type Problem = {
  "code": "unauthorized" | "unknown_actor" | "refused" | "not_found" | "stale" | "checks_failed" | "invalid_reason" | "invalid_request";
  "message": string;
  "checks"?: Array<Record<string, unknown>>;
};

export type ProblemCode = Problem["code"];
export type Priority = CardSummary["priority"];
export type CardState = Card["state"];
export type AllowedAction = Card["allowed"][number];
