import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { callAdmin } from "../lib/admin.js";

export default defineTool({
  description:
    "Create a WAV with admin synthesizeAudioTool (Kokoro, then Piper). Free only when VOICE_URL is set. If it is missing, refuse and do not call a speech API.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    text: z.string().trim().min(1).max(2000),
    voice: z.string().max(80).optional(),
  }),
  async execute(input) {
    if (!process.env.VOICE_URL?.trim()) {
      return {
        ok: false,
        created: false,
        configured: false,
        cost: "free/local",
        message: "VOICE_URL is not set. Local speech is not configured. No speech request was sent.",
      };
    }
    return callAdmin("speech", input);
  },
});
