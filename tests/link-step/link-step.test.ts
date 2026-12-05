/**
 * Decision 84: a person the desk doesn't know yet gets a button to the desk's
 * own link page. The page and its words come from the deployment.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { drawRefusal } from "../../agent/lib/cards.ts";
import { drawHome } from "../../agent/lib/home.ts";
import { LINK_ACTION, linkTarget, withLinkStep } from "../../agent/lib/link-step.ts";

const env = { DESK_LINK_URL: "https://desk.example/link", DESK_LINK_LABEL: "Link your desk login" };

test("the link page comes from the deployment, as http or https only, with plain button words", () => {
  assert.deepEqual(linkTarget(env), { url: "https://desk.example/link", label: "Link your desk login" });
  assert.equal(linkTarget({ DESK_LINK_URL: "http://127.0.0.1:5173/desk/link" })?.label, "Link yourself to the desk");
  assert.equal(linkTarget({}), undefined);
  assert.equal(linkTarget({ DESK_LINK_URL: "javascript:alert(1)" }), undefined);
  assert.equal(linkTarget({ DESK_LINK_URL: "not a url" }), undefined);
  assert.equal(linkTarget({ ...env, DESK_LINK_LABEL: "x".repeat(90) })?.label.length, 75);
});

test("only unknown_actor gets the step, and only when a link page is set", () => {
  const refusal = drawRefusal("The desk does not know who you are.");
  const linked = withLinkStep(refusal, { code: "unknown_actor" }, env);
  const button = (linked.blocks.at(-1) as unknown as { elements: { action_id: string; url: string; text: { text: string } }[] }).elements[0];
  assert.deepEqual([button.action_id, button.url, button.text.text], [LINK_ACTION, env.DESK_LINK_URL, env.DESK_LINK_LABEL]);
  assert.equal(withLinkStep(refusal, { code: "refused" }, env), refusal);
  assert.equal(withLinkStep(refusal, { code: "unknown_actor" }, {}), refusal);
});

test("the Home tab shows the link step to someone the desk doesn't know", t => {
  const original = process.env;
  t.after(() => { process.env = original; });
  process.env = { ...original, ...env };
  const blocks = drawHome({ problem: "The desk does not know who you are.", unknown: true }, new Date()).blocks;
  assert.equal(blocks.at(-1)?.type, "actions");
  assert.equal(drawHome({ problem: "Steve could not reach the desk." }, new Date()).blocks.some(block => block.type === "actions"), false);
});
