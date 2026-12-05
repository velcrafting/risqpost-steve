/**
 * Decision 84: a person the desk doesn't know yet gets a step to link
 * themselves. The desk answers 403 `unknown_actor`; Steve shows the desk's
 * message and a button to the desk's own link page. The page and its words
 * come from the deployment (`DESK_LINK_URL`, `DESK_LINK_LABEL`), so the core
 * names no desk. Steve never links anyone himself.
 */
import type { Drawn, SlackBlock } from "./cards.ts";

export const LINK_ACTION = "steve.link";

const DEFAULT_LABEL = "Link yourself to the desk";

/** The desk's link page and its button words, or undefined when none is set. */
export function linkTarget(
  env: Record<string, string | undefined> = { DESK_LINK_URL: process.env.DESK_LINK_URL, DESK_LINK_LABEL: process.env.DESK_LINK_LABEL },
) {
  const raw = env.DESK_LINK_URL?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const label = env.DESK_LINK_LABEL?.trim() || DEFAULT_LABEL;
  return { url: url.href, label: label.length > 75 ? label.slice(0, 74) + "…" : label };
}

/** A problem from the desk means "link first" only when it is `unknown_actor`. */
export function needsLink(problem: { code?: string } | undefined) {
  return problem?.code === "unknown_actor";
}

/** The button that opens the link page, as an actions block. */
export function linkBlock(env?: Record<string, string | undefined>): SlackBlock | undefined {
  const target = linkTarget(env);
  if (!target) return undefined;
  return {
    type: "actions",
    elements: [{
      type: "button",
      action_id: LINK_ACTION,
      style: "primary",
      text: { type: "plain_text", text: target.label, emoji: true },
      url: target.url,
    }],
  };
}

/** Add the link step to a drawn message when the desk doesn't know the person. */
export function withLinkStep(drawn: Drawn, problem: { code?: string } | undefined, env?: Record<string, string | undefined>): Drawn {
  if (!needsLink(problem)) return drawn;
  const block = linkBlock(env);
  return block ? { ...drawn, blocks: [...drawn.blocks, block] } : drawn;
}
