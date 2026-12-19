import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callAdmin } from "../lib/admin.js";

export default defineTool({
  description:
    "Create a PNG with admin generateImage (local ComfyUI SDXL). Free only when COMFY_URL is set. If it is missing, refuse and do not call an image API.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    prompt: z.string().trim().min(1).max(2000),
    negative_prompt: z.string().max(500).optional(),
    width: z.number().int().min(512).max(1344).optional(),
    height: z.number().int().min(512).max(1344).optional(),
    steps: z.number().int().min(10).max(40).optional(),
    seed: z.number().int().min(0).optional(),
  }),
  async execute(input) {
    if (!process.env.COMFY_URL?.trim()) {
      return {
        ok: false,
        created: false,
        configured: false,
        cost: "free/local",
        message: "COMFY_URL is not set. ComfyUI is not configured. No image request was sent.",
      };
    }
    return callAdmin("image", input);
  },
});
