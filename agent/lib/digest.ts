import { actorFromPrincipal } from "./actor.ts";
import { drawDigest } from "./cards.ts";
import type { desk } from "./desk-client.ts";
import type { Digest } from "./desk-types.ts";
import { sendDirectMessage } from "./slack-post.ts";

type DigestDesk = Pick<typeof desk, "listDigests" | "listWaiting">;

type DigestDeps = {
  desk?: DigestDesk;
  slackFetch?: typeof fetch;
};

export async function sendDigests(now: Date, deps: DigestDeps = {}) {
  let client: DigestDesk;
  let digests: Digest[];
  try {
    client = deps.desk ?? (await import("./desk-client.ts")).desk;
    ({ digests } = await client.listDigests());
    if (!Array.isArray(digests)) throw new Error("Invalid digest list.");
  } catch {
    console.error("Could not read the digest list. Digests sent: 0. Failed: 0.");
    return { sent: 0, failed: 0, deskUnavailable: true };
  }

  let sent = 0;
  let failed = 0;
  for (const digest of digests) {
    try {
      const actor = actorFromPrincipal(digest.actor);
      if (!actor) throw new Error("Invalid Slack identity.");
      const { cards } = await client.listWaiting(actor);
      if (!cards.length) continue;
      const userId = actor.split(":")[2];
      await sendDirectMessage(userId, drawDigest(digest, cards, now, { pin: true }), deps.slackFetch);
      sent++;
    } catch {
      failed++;
    }
  }

  console.log(`Digests sent: ${sent}. Failed: ${failed}.`);
  return { sent, failed, deskUnavailable: false };
}
