/**
 * Steve's runtime settings.
 *
 * `defaultTools: false` removes eve's shell, file and web tools. Steve reads
 * text written by strangers (the items people decide about), so he must not
 * hold tools that text could misuse. He has the desk, and nothing else.
 *
 * The model is the project owner's choice. This is eve's documented default.
 */
import { defineAgent } from "eve";

export default defineAgent({
  model: "openai/gpt-6-luna-fast",
  reasoning: "high",
  defaultTools: false,
});
