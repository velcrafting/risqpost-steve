/**
 * Beat 1: the batched digest. One message per person, not one per card.
 * No model runs here.
 *
 * The cron is a default. The desk owns quiet hours and cadence when it has them.
 */
import { defineSchedule } from "eve/schedules";
import { botRequest } from "../lib/card-follow.ts";
import { sendDigests } from "../lib/digest.ts";
import { syncRooms } from "../lib/rooms.ts";
import { syncWarRooms } from "../lib/warroom.ts";

export default defineSchedule({
  cron: "0 9,13,16 * * 1-5",
  async run({ waitUntil }) {
    waitUntil(sendDigests(new Date()));
    // Decision 80: newly routed cards into their rooms, and the desk's numbers into report rooms.
    waitUntil(syncRooms(botRequest, { report: true }));
    // Decision 86: war rooms for the crises the desk flags.
    waitUntil(syncWarRooms(botRequest));
  },
});
