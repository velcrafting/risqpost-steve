/**
 * The actor is the person a request is for, as the chat platform identifies
 * them: `slack:<team id>:<user id>`. Steve sends it to the desk with every
 * per-person request. The desk maps it to a person and applies that person's
 * role and visibility. Steve never decides what a person may do.
 *
 * Both lanes build the actor here, so the format has one definition.
 */

/** Header that carries the actor to the desk. */
export const ACTOR_HEADER = "X-Desk-Actor";

const ACTOR_PATTERN = /^slack:[A-Za-z0-9]+:[A-Za-z0-9]+$/;

/** Actor for a Slack click or command. `teamId` and `userId` come from the signed request. */
export function actorFromSlack(teamId: string | undefined, userId: string): string {
  if (!teamId) throw new Error("Slack did not report a workspace for this request.");
  const actor = `slack:${teamId}:${userId}`;
  if (!ACTOR_PATTERN.test(actor)) throw new Error("Slack sent an identity Steve cannot use.");
  return actor;
}

/**
 * Actor for a model turn, from eve's verified caller (`session.auth.current.principalId`).
 * Returns `null` for a bot, an app, or no caller: those are never a person.
 */
export function actorFromPrincipal(principalId: string | null | undefined): string | null {
  return principalId && ACTOR_PATTERN.test(principalId) ? principalId : null;
}
