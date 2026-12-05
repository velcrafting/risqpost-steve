/**
 * Map P14: Steve's own route for Slack interactivity, so his forms work.
 *
 * Slack sends every click and form submission to one Request URL. eve 1.6.1
 * passes on only its own modals' submissions, so the owner points
 * interactivity here (docs/run-live.md). This route checks Slack's signature,
 * answers the Edit form itself, and passes every other request, unchanged and
 * still signed, to eve's Slack route. No model runs here.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { defineChannel } from "eve/channels";
import { handleEditClosed, handleEditSubmission, isEditClosed, isEditSubmission } from "../lib/edit-form.ts";

export const FORMS_ROUTE = "/eve/v1/slack-forms";
const SLACK_ROUTE = "/eve/v1/slack";
/** Slack's own advice: refuse a request signed more than five minutes ago. */
const MAX_SKEW_SECONDS = 300;

/** Check Slack's v0 signature over the raw body. The secret comes from the environment. */
export function verifySlackSignature(headers: Headers, body: string, secret = process.env.SLACK_SIGNING_SECRET, now = Date.now()) {
  const timestamp = headers.get("x-slack-request-timestamp") ?? "";
  const signature = headers.get("x-slack-signature") ?? "";
  if (!secret || !/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const expected = "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readPayload(body: string): Record<string, unknown> | null {
  try {
    const raw = new URLSearchParams(body).get("payload");
    const payload = raw ? JSON.parse(raw) as unknown : null;
    return payload && typeof payload === "object" ? payload as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export default defineChannel({
  routes: [
    {
      method: "POST",
      path: FORMS_ROUTE,
      async handler(request, { waitUntil }) {
        const body = await request.text();
        if (!verifySlackSignature(request.headers, body)) return new Response("Invalid signature", { status: 401 });
        const payload = readPayload(body);
        if (payload && isEditSubmission(payload)) {
          return Response.json(await handleEditSubmission(payload, { waitUntil }));
        }
        if (payload && isEditClosed(payload)) {
          handleEditClosed(payload, { waitUntil });
          return new Response(null, { status: 200 });
        }
        // Everything else is eve's: the same bytes and signature, to eve's own Slack route.
        // Behind a proxy or tunnel the request names the public host; STEVE_FORWARD_ORIGIN keeps the hop local.
      const forwarded = await fetch(new URL(SLACK_ROUTE, process.env.STEVE_FORWARD_ORIGIN || request.url), {
          method: "POST",
          headers: {
            "content-type": request.headers.get("content-type") ?? "application/x-www-form-urlencoded",
            "x-slack-request-timestamp": request.headers.get("x-slack-request-timestamp") ?? "",
            "x-slack-signature": request.headers.get("x-slack-signature") ?? "",
          },
          body,
        });
        return new Response(forwarded.body, { status: forwarded.status, headers: forwarded.headers });
      },
    },
  ],
});
