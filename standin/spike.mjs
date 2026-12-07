/**
 * Decision 92: fire a made-up listening spike on the stand-in desk, local or
 * hosted. The desk makes a crisis card and tells Steve with a signed
 * `listening.spike` event; Steve opens the war room by himself.
 *
 *   node standin/spike.mjs [war room id]
 */
const [warroomId, ...extra] = process.argv.slice(2);

async function fire() {
  if (extra.length) return "Usage: node standin/spike.mjs [war room id]";
  let url;
  try {
    url = new URL("standin/spike", (process.env.DESK_URL ?? "").replace(/\/?$/, "/"));
  } catch {
    return "Set DESK_URL to the stand-in desk.";
  }
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.DESK_TOKEN ?? ""}`, "content-type": "application/json" },
      body: JSON.stringify(warroomId ? { warroom_id: warroomId } : {}),
    });
  } catch {
    return "Could not reach the desk. Check DESK_URL.";
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) return body.message ?? `The desk refused the spike (${response.status}).`;
  console.log(`Spike fired in ${body.warroom_id}: crisis card ${body.card_id}. St. Eve is putting the kettle on.`);
}

const problem = await fire();
if (problem) {
  console.error(problem);
  process.exitCode = 1;
}
