import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";

export default defineTool({
  description: "Validate an editable Duet storyboard. Return a local job proposal without executing or transmitting it.",
  execution: "server",
  effect: "read",
  inputSchema: z.object({
    title: z.string().trim().min(1).max(120),
    aspect: z.enum(["9:16", "16:9", "1:1"]),
    narration: z.string().max(1000).default(""),
    shots: z.array(z.object({
      prompt: z.string().trim().min(1).max(600),
      duration: z.number().int().min(1).max(10),
      move: z.enum(["still", "push", "pull", "pan-left", "pan-right"]),
      seed: z.number().int().min(0).max(2147483647),
      caption: z.string().max(160).default(""),
    })).min(1).max(6),
  }),
  async execute(board) {
    const seconds = board.shots.reduce((total, shot) => total + shot.duration, 0);
    if (seconds > 30) throw new Error("The preview exceeds 30 seconds.");
    return { seconds, frames: seconds * 24, status: "proposal",
      job: { text: board.title, tool: "render_video", profile: "dot", mode: "supervised", args: board } };
  },
});
