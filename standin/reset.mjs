/**
 * Decision 101: start the stand-in desk over from its fixture, local or hosted,
 * so due times count from now. Role switches stay. Handy before a demo take.
 *
 *   node standin/reset.mjs
 */
async function reset() {
  let url;
  try {
    url = new URL("standin/reset", (process.env.DESK_URL ?? "").replace(/\/?$/, "/"));
  } catch {
    return "Set DESK_URL to the stand-in desk.";
  }
  let response;
  try {
    response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${process.env.DESK_TOKEN ?? ""}` } });
  } catch {
    return "Could not reach the desk. Check DESK_URL.";
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) return body.message ?? `The desk refused the reset (${response.status}).`;
  console.log(`Desk reset at ${body.started_at}. Every card is waiting again. St. Eve approves of fresh starts.`);
}

const problem = await reset();
if (problem) {
  console.error(problem);
  process.exitCode = 1;
}
