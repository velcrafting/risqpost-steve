/**
 * Steve's runtime settings.
 *
 * `defaultTools: false` removes eve's shell, file and web tools. Steve reads
 * text written by strangers (the items people decide about), so he must not
 * hold tools that text could misuse. He has the desk, and nothing else.
 *
 * The model is the project owner's choice (decision 74). Hosted on Vercel:
 * Claude through ANTHROPIC_API_KEY in the server environment. In local
 * `eve dev`: the owner's ChatGPT subscription through `/login`, which
 * deployments refuse.
 */
import { defineAgent } from "eve";
import { anthropic } from "eve/models/anthropic";
import { chatgpt } from "eve/models/openai";

export default defineAgent({
  model: process.env.VERCEL ? anthropic("claude-sonnet-5-5") : chatgpt(),
  reasoning: "high",
  defaultTools: false,
});
