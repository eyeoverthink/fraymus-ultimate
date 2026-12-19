import { existsSync } from "node:fs";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callAdmin } from "../lib/admin.js";

export default defineTool({
  description:
    "Create a moving H.264 MP4 with admin generateVideo on the operator ComfyUI graph. Free only when COMFY_URL and COMFY_VIDEO_WORKFLOW are set. If either is missing, refuse and do not call a video API.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    prompt: z.string().trim().min(1).max(2000),
    seed: z.number().int().min(0).max(2147483647).optional(),
  }),
  async execute(input) {
    const configured = process.env.COMFY_VIDEO_WORKFLOW?.trim();
    const workflow = configured ? path.resolve(configured) : "";
    if (!process.env.COMFY_URL?.trim() || !workflow || !existsSync(workflow)) {
      return {
        ok: false,
        created: false,
        configured: false,
        cost: "free/local",
        message:
          "COMFY_URL or COMFY_VIDEO_WORKFLOW is not set to a local graph. No video request was sent.",
      };
    }
    return callAdmin("motion", input, { COMFY_VIDEO_WORKFLOW: workflow });
  },
});
