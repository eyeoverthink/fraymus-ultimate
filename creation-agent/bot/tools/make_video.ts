import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { sandboxTools, underWorkspace, workspace } from "../lib/paths.js";

export default defineTool({
  description:
    "Create a narrated MP4 with install/sandbox/workspace/tools/make_video.py (Piper, faster-whisper, Pillow, FFmpeg). Free and local. If Piper or Whisper is missing, return that fact and do not invent audio.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    text: z.string().trim().min(1).max(2000),
    title: z.string().max(120).optional(),
    out: z.string().regex(/^[A-Za-z0-9_./-]+\.mp4$/).default("videos/clip.mp4"),
    size: z.enum(["1280x720", "1080x1920", "960x960"]).default("1280x720"),
  }),
  async execute(input) {
    let out: string;
    try {
      out = underWorkspace(input.out);
    } catch (err) {
      return { ok: false, created: false, error: (err as Error).message };
    }
    mkdirSync(path.dirname(out), { recursive: true });
    mkdirSync(path.join(workspace(), "receipts"), { recursive: true });
    const args = [
      path.join(sandboxTools, "make_video.py"),
      "--text",
      input.text,
      "--out",
      out,
      "--size",
      input.size,
    ];
    if (input.title) args.push("--title", input.title);
    const run = spawnSync("python3", args, {
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 2_000_000,
      env: {
        ...process.env,
        FRAYMUS_RECEIPTS: path.join(workspace(), "receipts", "chain.jsonl"),
      },
    });
    const stdout = (run.stdout || "").trim().slice(0, 4000);
    const stderr = (run.stderr || run.error?.message || "").trim().slice(0, 800);
    return {
      ok: run.status === 0,
      created: run.status === 0,
      out,
      stdout,
      stderr,
    };
  },
});
