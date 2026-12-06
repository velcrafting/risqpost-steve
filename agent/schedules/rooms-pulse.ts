/**
 * Decision 85: keep each room's command center current between changes, so its
 * due times and the "Last 24h" feed don't go stale. Canvas edits send no
 * messages. No model runs.
 */
import { defineSchedule } from "eve/schedules";
import { botRequest } from "../lib/card-follow.ts";
import { refreshCommandCenters } from "../lib/command-center.ts";
import { syncWarRooms } from "../lib/warroom.ts";

export const PULSE_EVERY_MINUTES = 15;

export default defineSchedule({
  cron: `*/${PULSE_EVERY_MINUTES} 7-19 * * 1-5`,
  async run({ waitUntil }) {
    waitUntil(refreshCommandCenters(botRequest));
    // Decision 86: war rooms open for new crises, and their canvases and live topics stay current.
    waitUntil(syncWarRooms(botRequest));
  },
});
