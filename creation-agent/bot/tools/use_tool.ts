import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callOuroboros } from "../lib/call.js";

export default defineTool({
  description:
    "Run a promoted text recipe with factory/evolution.py use_tool. Refuses when that name has no promoted version. Same input repeats the same transform.",
  execution: "server",
  effect: "idempotent",
  inputSchema: z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
    input: z.string().max(8000),
  }),
  async execute({ name, input }) {
    return callOuroboros("use_tool", { name, input });
  },
});
