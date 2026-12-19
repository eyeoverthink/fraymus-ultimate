import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callOuroboros } from "../lib/call.js";

export default defineTool({
  description:
    "Create a new UTF-8 file and commit it with factory/coding.py write_file. Checks out the task first. Refuses when the path already exists.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    task: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    path: z.string().trim().min(1).max(200),
    content: z.string().max(200_000),
  }),
  async execute(input) {
    return callOuroboros("write_file", input);
  },
});
