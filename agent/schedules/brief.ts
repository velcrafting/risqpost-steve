/**
 * Decision 87: the executive brief, by DM, to each person the desk names as an
 * executive. Monday's covers the week; the other weekdays', the day before.
 * The narrative's model runs here when hosted; the numbers need none.
 */
import { defineSchedule } from "eve/schedules";
import { sendBriefs } from "../lib/brief.ts";
import { botRequest } from "../lib/card-follow.ts";

export default defineSchedule({
  cron: "30 8 * * 1-5",
  async run({ waitUntil }) {
    waitUntil(sendBriefs(botRequest));
  },
});
