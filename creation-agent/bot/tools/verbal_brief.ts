import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callOuroboros } from "../lib/call.js";

export default defineTool({
  description:
    "Create a WHAT/WHO/OUTPUT/DONE/CONSTRAINT brief with factory/hermes.py. Local text only. Same input returns the same brief.",
  execution: "server",
  effect: "idempotent",
  inputSchema: z.object({
    what: z.string().trim().min(1).max(400),
    who: z.string().trim().min(1).max(200),
    output: z.string().trim().min(1).max(400),
    done: z.string().trim().min(1).max(400),
    constraint: z.string().trim().min(1).max(400).optional(),
  }),
  async execute(input) {
    return callOuroboros("verbal_brief", input);
  },
});
