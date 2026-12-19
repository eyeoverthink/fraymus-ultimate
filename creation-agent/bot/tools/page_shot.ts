import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { publicPageUrl } from "../lib/public-url.js";
import { agentDir, realFile, sandboxTools, underWorkspace, workspace } from "../lib/paths.js";

export default defineTool({
  description:
    "Save a PNG plus a JSON status report with install/sandbox/workspace/tools/shot.py (Playwright Chromium). Public http(s) pages only. Loopback, private-network, and metadata targets are blocked, including redirects and subresources, unless CREATION_AGENT_ALLOW_LOCAL_PAGES=1. File URLs then still have to resolve inside the workspace. If Playwright is missing, return that fact.",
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
      url = await publicPageUrl(input.url);
      out = underWorkspace(input.out);
      mkdirSync(path.dirname(out), { recursive: true });
      out = realFile(out);
    } catch (err) {
      return { ok: false, created: false, error: (err as Error).message };
    }
    const args = [
      path.join(agentDir, "bot/lib/shot_guard.py"),
      path.join(sandboxTools, "shot.py"),
      url,
      out,
      "--width",
      String(input.width),
      "--height",
      String(input.height),
    ];
    if (input.full) args.push("--full");
    const run = spawnSync("python3", args, {
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 2_000_000,
      env: {
        ...process.env,
        CREATION_WORKSPACE_REAL: workspace(),
        CREATION_AGENT_ALLOW_LOCAL_PAGES: process.env.CREATION_AGENT_ALLOW_LOCAL_PAGES ?? "",
      },
    });
    return {
      ok: run.status === 0,
      created: run.status === 0,
      path: out,
      out,
      stdout: (run.stdout || "").trim().slice(0, 4000),
      stderr: (run.stderr || run.error?.message || "").trim().slice(0, 800),
    };
  },
});
