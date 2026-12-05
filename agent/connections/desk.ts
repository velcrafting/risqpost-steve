/**
 * The desk, for the conversation lane. eve turns each contract operation into
 * a tool the model can call (`desk__getCard`, `desk__decideCard`, ...).
 *
 * Three rules are fixed here:
 * - the model never chooses who it acts for: the actor comes from eve's
 *   verified caller;
 * - the model never sees or sets the idempotency key;
 * - every write waits for a person's approval.
 */
import { defineOpenAPIConnection } from "eve/connections";
import spec from "../../contract/desk.openapi.json" with { type: "json" };
import { ACTOR_HEADER, actorFromPrincipal } from "../lib/actor.ts";
import { deskToken, deskUrl } from "../lib/config.ts";

const WRITES = new Set(["desk__decideCard", "desk__actOnCard", "desk__proposeDraft", "desk__suggestEdit"]);

export default defineOpenAPIConnection({
  spec,
  baseUrl: deskUrl(),
  description:
    "The desk: the source of decisions. Read what waits for the person, show a card, check an edit, record a decision, show what happened, propose a drafted reply to a chat thread, and suggest wording for a card.",
  // `listDigests` and `listRooms` are service-level. Only the button lane and schedules call them.
  operations: {
    allow: ["listWaiting", "getCard", "checkEdit", "decideCard", "actOnCard", "listActivity", "proposeDraft", "suggestEdit"],
  },
  auth: {
    principalType: "app",
    getToken: async () => ({ token: deskToken() }),
  },
  toolCall: {
    providedArguments: {
      [ACTOR_HEADER]: ({ session }) => {
        const actor = actorFromPrincipal(session.auth.current?.principalId);
        if (!actor) throw new Error("Steve acts only for a person he can identify.");
        return actor;
      },
      "Idempotency-Key": ({ callId }) => callId,
    },
  },
  approval: ({ toolName }) => (WRITES.has(toolName) ? "user-approval" : "not-applicable"),
});
