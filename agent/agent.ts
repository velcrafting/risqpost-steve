/**
 * Steve's runtime settings.
 *
 * `defaultTools: false` removes eve's shell, file and web tools. Steve reads
 * text written by strangers (the items people decide about), so he must not
 * hold tools that text could misuse. He has the desk, and nothing else.
 *
 * The model is the project owner's choice. For now: the owner's ChatGPT
 * subscription through `/login` in local `eve dev` (local only; `eve deploy`
 * refuses it). Later: `anthropic(...)` from "eve/models/anthropic" with
 * ANTHROPIC_API_KEY.
 */
import { defineAgent } from "eve";
import { chatgpt } from "eve/models/openai";

export default defineAgent({
  model: chatgpt(), // gpt-6-luna-fast
  reasoning: "high",
  defaultTools: false,
});
