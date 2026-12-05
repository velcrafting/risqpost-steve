import assert from "node:assert/strict";

export type SlackControl = {
  action_id: string;
  value?: string;
  options?: { value: string }[];
};

export type SlackMessageCall = {
  channel?: string;
  text?: string;
  mrkdwn?: string;
  ts?: string;
  thread_ts?: string;
  user?: string;
  blocks?: { type: string; text?: { type: string; text: string }; elements?: SlackControl[]; accessory?: SlackControl }[];
  [field: string]: unknown;
};

export function createFakeSlack(
  reply: (method: string, body: SlackMessageCall) => { ok: boolean } = () => ({ ok: true }),
) {
  const calls: { method: string; body: SlackMessageCall }[] = [];
  /** The bearer token on each call, in order. */
  const tokens: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, "https://slack.invalid");
    assert.equal(request.method, "POST");
    const method = url.pathname.split("/").at(-1)!;
    const fields = Object.fromEntries(new URLSearchParams(await request.text()));
    const body: SlackMessageCall = {
      ...fields,
      blocks: fields.blocks === undefined ? undefined : JSON.parse(fields.blocks),
      ...(fields.attachments !== undefined && { attachments: JSON.parse(fields.attachments) }),
    };
    calls.push({ method, body });
    tokens.push(request.headers.get("authorization")?.replace(/^Bearer /, "") ?? fields.token ?? "");
    return Response.json(reply(method, body));
  };
  return { calls, fetch, tokens };
}
