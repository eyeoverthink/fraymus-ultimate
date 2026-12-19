import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callOuroboros } from "../lib/call.js";

export default defineTool({
  description:
    "Export a seeded persona as a system prompt or YAML card via factory/persona.py. The slug must already exist. This does not invent a persona.",
  execution: "server",
  effect: "read",
  inputSchema: z.object({
    slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    format: z.enum(["prompt", "yaml"]).default("prompt"),
  }),
  async execute(input) {
    return callOuroboros("persona_export", input);
  },
});
