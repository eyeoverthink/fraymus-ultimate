import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callOuroboros } from "../lib/call.js";

export default defineTool({
  description:
    "Store a sourced script with spine/runtime.py. Pass source to archive an excerpt first; each line must cite that id or an id already stored on the project. Does not invent citations.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    title: z.string().trim().min(1).max(120).optional(),
    project: z.string().trim().min(1).max(80).optional(),
    source: z
      .object({
        title: z.string().trim().min(1).max(256),
        url: z.string().trim().min(1).max(2048),
        text: z.string().trim().min(1).max(16000),
      })
      .optional(),
    lines: z
      .array(
        z.object({
          text: z.string().trim().min(1).max(1600),
          sources: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
        })
      )
      .min(1)
      .max(100),
  }),
  async execute(input) {
    return callOuroboros("save_script", input);
  },
});
