import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { sandboxTools, underWorkspace, workspace } from "../lib/paths.js";

function allowedUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith("file://")) {
    const file = fileURLToPath(url);
    underWorkspace(path.relative(workspace(), file));
    return url;
  }
  throw new Error("URL must be http, https, or a file inside the creation workspace");
}

export default defineTool({
  description:
    "Save a PNG plus a JSON status report with install/sandbox/workspace/tools/shot.py (Playwright Chromium). Free and local. If Playwright is missing, return that fact.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    url: z.string().trim().min(1).max(2000),
    out: z.string().regex(/^[A-Za-z0-9_./-]+\.png$/).default("shots/page.png"),
    width: z.number().int().min(320).max(1920).default(1280),
    height: z.number().int().min(240).max(1920).default(800),
    full: z.boolean().default(false),
  }),
  async execute(input) {
    let url: string;
    let out: string;
    try {
      url = allowedUrl(input.url);
      out = underWorkspace(input.out);
    } catch (err) {
      return { ok: false, created: false, error: (err as Error).message };
    }
    mkdirSync(path.dirname(out), { recursive: true });
    const args = [
      path.join(sandboxTools, "shot.py"),
      url,
      out,
      "--width",
      String(input.width),
      "--height",
      String(input.height),
    ];
    if (input.full) args.push("--full");
    const run = spawnSync("python3", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 2_000_000 });
    return {
      ok: run.status === 0,
      created: run.status === 0,
      out,
      stdout: (run.stdout || "").trim().slice(0, 4000),
      stderr: (run.stderr || run.error?.message || "").trim().slice(0, 800),
    };
  },
});
