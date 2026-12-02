import { sendDigests } from "../agent/lib/digest.ts";

const { failed, deskUnavailable } = await sendDigests(new Date());
if (failed || deskUnavailable) process.exitCode = 1;
