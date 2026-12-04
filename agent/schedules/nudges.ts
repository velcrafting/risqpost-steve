/**
 * Deadline nudges: "due in about an hour", by DM, with no model call.
 * Same working days as the digest. The desk owns quiet hours when it has them.
 */
import { defineSchedule } from "eve/schedules";
import { NUDGE_EVERY_MINUTES, sendNudges } from "../lib/nudges.ts";

export default defineSchedule({
  cron: `*/${NUDGE_EVERY_MINUTES} 8-17 * * 1-5`,
  async run({ waitUntil }) {
    waitUntil(sendNudges(new Date()));
  },
});
