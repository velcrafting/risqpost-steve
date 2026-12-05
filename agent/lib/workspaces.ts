/**
 * Steve in more than one Slack workspace (decision 81).
 *
 * Each workspace runs its own copy of Steve's Slack app, made from the same
 * manifest, against the same deployment. A workspace's bot token is
 * `SLACK_BOT_TOKEN_<team id>`; without one, `SLACK_BOT_TOKEN` serves. Every
 * request must carry a valid signature from one of the apps' signing secrets:
 * `SLACK_SIGNING_SECRET` and any `SLACK_SIGNING_SECRET_<name>`.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SlackBotTokenContext } from "eve/channels/slack";

const TEAM = /^[A-Z0-9]+$/;
const MAX_SKEW_SECONDS = 300;

/** The bot token for the workspace a request came from. */
export function botTokenFor({ teamId }: SlackBotTokenContext = {}): string {
  const own = teamId && TEAM.test(teamId) ? process.env[`SLACK_BOT_TOKEN_${teamId}`] : undefined;
  const token = own || process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Error("Steve has no Slack bot token for this workspace.");
  return token;
}

function signingSecrets(): string[] {
  return Object.entries(process.env)
    .filter(([name, value]) => (name === "SLACK_SIGNING_SECRET" || name.startsWith("SLACK_SIGNING_SECRET_")) && value)
    .map(([, value]) => value!);
}

/** Slack's v0 signature check, against each app's signing secret. True when one matches. */
export function verifySlackWorkspace(request: Request, body: string, now = Date.now()): boolean {
  const timestamp = request.headers.get("x-slack-request-timestamp") ?? "";
  const signature = request.headers.get("x-slack-signature") ?? "";
  if (!/^\d+$/.test(timestamp) || !/^v0=[0-9a-f]{64}$/.test(signature)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const given = Buffer.from(signature);
  for (const secret of signingSecrets()) {
    const expected = Buffer.from(`v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`);
    if (timingSafeEqual(expected, given)) return true;
  }
  return false;
}
