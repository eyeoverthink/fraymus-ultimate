import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callOuroboros } from "../lib/call.js";

const step = z.object({
  op: z.enum([
    "upper",
    "lower",
    "trim",
    "slug",
    "lines",
    "join",
    "prefix",
    "suffix",
    "replace",
    "take",
    "shot_prompts",
  ]),
  text: z.string().max(200).optional(),
  find: z.string().max(200).optional(),
  with: z.string().max(200).optional(),
  sep: z.string().max(20).optional(),
  n: z.number().int().min(1).max(100).optional(),
});

export default defineTool({
  description:
    "Propose a versioned text recipe with factory/evolution.py propose_tool. Writes component.json. Does not promote the recipe.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    name: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
    description: z.string().trim().min(1).max(400),
    recipe: z.array(step).min(1).max(12),
    fixtures: z
      .array(
        z.object({
          input: z.string().max(4000),
          expect: z.string().max(4000),
        })
      )
      .min(1)
      .max(8),
  }),
  async execute(input) {
    return callOuroboros("propose_tool", input);
  },
});
