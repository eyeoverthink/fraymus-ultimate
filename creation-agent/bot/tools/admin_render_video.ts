import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callAdmin } from "../lib/admin.js";
import { hasCommand } from "../lib/gates.js";

export default defineTool({
  description:
    "Encode an H.264 MP4 from existing /api/agent-media/ stills with admin renderVideo and FFmpeg. Runs only when AGENT_VIDEO=1 and ffmpeg and ffprobe are on PATH. Does not call a paid video API. For a new illustrated clip, use render_video.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    format: z.enum(["landscape", "portrait", "square"]).optional(),
    title: z.string().max(80).optional(),
    audio: z.string().max(300).optional(),
    shots: z
      .array(
        z.object({
          image: z.string().min(1).max(300),
          seconds: z.number().int().min(1).max(10),
          text: z.string().max(120).optional(),
          motion: z.enum(["still", "push_in", "pull_out", "pan_left", "pan_right"]).optional(),
        })
      )
      .min(1)
      .max(6),
  }),
  async execute(input) {
    if (process.env.AGENT_VIDEO !== "1" || !hasCommand("ffmpeg") || !hasCommand("ffprobe")) {
      return {
        ok: false,
        created: false,
        configured: false,
        cost: "free/local",
        message:
          "Admin still-to-MP4 needs AGENT_VIDEO=1 plus ffmpeg and ffprobe. That encode was not started.",
      };
    }
    return callAdmin("video", input);
  },
});
