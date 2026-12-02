/**
 * Types for the desk contract (`contract/desk.openapi.json`).
 * The contract is the source of truth. Package P01 replaces this file with
 * types generated from it; until then, keep the two in step by hand.
 */

export type Priority = "urgent" | "normal";
export type CardState = "waiting" | "awaiting_approval" | "held" | "done";
export type AllowedAction = "decide" | "edit" | "hold" | "skip" | "escalate";

export interface Person {
  id: string;
  display_name: string;
}

export interface Digest {
  actor: string;
  waiting: number;
  urgent: number;
  oldest_due_at?: string | null;
}

export interface CardSummary {
  id: string;
  title: string;
  group: string;
  priority: Priority;
  due_at?: string | null;
  version: string;
}

export interface Card extends CardSummary {
  state: CardState;
  item: { text: string; author?: string | null; at?: string | null; link?: string | null };
  why: string;
  choices: { id: string; label?: string | null; text: string }[];
  allowed: AllowedAction[];
  escalation_reasons: { id: string; label: string }[];
  history_note?: string | null;
}

export interface CheckResult {
  ok: boolean;
  checks: { id: string; passed: boolean; message: string }[];
}

export interface Receipt {
  id: string;
  card_id: string;
  action: "decide" | "hold" | "skip" | "escalate";
  outcome: "done" | "awaiting_approval" | "held" | "skipped" | "escalated";
  actor: Person;
  at: string;
  summary: string;
  next?: Person | null;
}

export type ProblemCode =
  | "unauthorized"
  | "unknown_actor"
  | "refused"
  | "not_found"
  | "stale"
  | "checks_failed"
  | "invalid_reason"
  | "invalid_request";

export interface Problem {
  code: ProblemCode;
  message: string;
  checks?: CheckResult["checks"];
}
