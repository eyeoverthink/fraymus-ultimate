import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callOuroboros } from "../lib/call.js";

const shot = z.object({
  prompt: z.string().trim().min(1).max(600),
  duration: z.number().int().min(1).max(10),
  move: z.enum(["still", "push", "pull", "pan-left", "pan-right"]),
  seed: z.number().int().min(0).max(2147483647),
  caption: z.string().max(160).optional(),
  asset: z.string().max(200).optional(),
  trim: z.number().min(0).max(86400).optional(),
  freeze: z.boolean().optional(),
  zoom: z.tuple([z.number(), z.number()]).optional(),
});

export default defineTool({
  description:
    "Create a local MP4 with Ouroboros apps/media.py render (Pillow stills and FFmpeg, 24 fps, 1–6 shots, at most 30 seconds). Not a paid video model. Leave narration empty unless a project WAV basename is passed as audio. Pass project to read that project's assets directory. On failure, report the error and do not describe a video.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    project: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).optional(),
    title: z.string().trim().min(1).max(120),
    aspect: z.enum(["9:16", "16:9", "1:1"]),
    narration: z.string().max(280).optional(),
    audio: z.string().max(200).optional(),
    parent: z.string().max(64).optional(),
    shots: z.array(shot).min(1).max(6),
  }),
  async execute(input) {
    return callOuroboros("render_video", input, 180_000);
  },
});
