import { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { actorFromPrincipal } from "../agent/lib/actor.ts";

const actor = actorFromPrincipal(process.env.STEVE_DEMO_ACTOR);
const [personId, ...extra] = process.argv.slice(2);

/** A hosted desk (decision 74) keeps role switches in its own log. */
function hostedDesk() {
  try {
    const url = new URL(process.env.DESK_URL ?? "");
    return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ? null : url;
  } catch {
    return null;
  }
}

async function switchHostedRole(desk) {
  let response;
  try {
    response = await fetch(new URL("standin/actors", desk.href.replace(/\/?$/, "/")), {
      method: "PUT",
      headers: { authorization: `Bearer ${process.env.DESK_TOKEN ?? ""}`, "content-type": "application/json" },
      body: JSON.stringify({ actor, person: personId }),
    });
  } catch {
    return "Could not reach the hosted desk. Check DESK_URL.";
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) return body.message ?? `The hosted desk refused the switch (${response.status}).`;
  console.log(`You are now ${body.display_name} (${body.person}) on the hosted desk.`);
}

async function switchRole() {
  if (!personId || extra.length) return "Usage: node standin/as.mjs <person id>";
  if (!actor) return "Set STEVE_DEMO_ACTOR to a Slack workspace and user identity.";
  const desk = hostedDesk();
  if (desk) return switchHostedRole(desk);

  const fixturePath = process.env.STANDIN_FIXTURE ??
    new URL("../desks/risqpost/fixtures/desk.json", import.meta.url);
  let person;
  try {
    const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
    person = fixture.people.find(({ id }) => id === personId);
  } catch {
    return "Could not read fixture people. Check STANDIN_FIXTURE.";
  }
  if (!person) return "Unknown fixture person ID.";
  if (typeof person.display_name !== "string") return "The fixture person needs a display name.";

  const mapPath = new URL("./actors.local.json", import.meta.url);
  const temporary = new URL("./.env.actors.local.tmp", import.meta.url);
  try {
    // An exclusive sibling file serializes switches and lets the desk read a complete map.
    const fd = openSync(temporary, "wx", 0o600);
    try {
      try {
        let actors = {};
        try {
          actors = JSON.parse(readFileSync(mapPath, "utf8"));
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        if (!actors || typeof actors !== "object" || Array.isArray(actors) ||
            Object.values(actors).some(id => typeof id !== "string")) {
          throw new Error("Invalid map.");
        }
        actors[actor] = person.id;
        writeFileSync(fd, JSON.stringify(actors, null, 2) + "\n");
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, mapPath);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  } catch {
    return "Could not update the local actor map. Check the file and retry after any other switch finishes.";
  }
  console.log(`You are now ${person.display_name} (${person.id}).`);
}

const error = await switchRole();
if (error) {
  console.error(error);
  process.exitCode = 1;
}
