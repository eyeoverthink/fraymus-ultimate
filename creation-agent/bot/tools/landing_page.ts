import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callOuroboros } from "../lib/call.js";

export default defineTool({
  description:
    "Create index.html and styles.css in an isolated local git checkout via factory/coding.py landing_page, then run its offline link check. No git remote and no deploy.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    task: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(4000),
  }),
  async execute(input) {
    return callOuroboros("landing_page", input);
  },
});
