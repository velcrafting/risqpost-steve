/**
 * Beat 1: the batched digest. One message per person, not one per card.
 * No model runs here. Package P05 implements `sendDigests`.
 *
 * The cron is a default. The desk owns quiet hours and cadence when it has them.
 */
import { defineSchedule } from "eve/schedules";
import { sendDigests } from "../lib/digest.ts";

export default defineSchedule({
  cron: "0 9,13,16 * * 1-5",
  async run({ waitUntil }) {
    waitUntil(sendDigests(new Date()));
  },
});
