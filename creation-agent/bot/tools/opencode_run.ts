import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { FREE_OPENCODE_IDS, hasCommand, opencodeCredential } from "../lib/gates.js";
import { workspace } from "../lib/paths.js";

export default defineTool({
  description:
    "Create code or text with `opencode run --model opencode/<free-id>`. Default id is big-pickle. Runs only when the opencode CLI is installed and a Console login or OPENCODE_API_KEY is present. Refuses every other model. Does not call SWE or a paid model.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    prompt: z.string().trim().min(1).max(8000),
    model: z.enum(FREE_OPENCODE_IDS).default("big-pickle"),
  }),
  async execute(input) {
    const selector = `opencode/${input.model}`;
    if (!hasCommand("opencode")) {
      return {
        ok: false,
        created: false,
        called: false,
        model: selector,
        message: "The opencode CLI is not installed. No model was called.",
      };
    }
    const credential = opencodeCredential();
    if (!credential.present) {
      return {
        ok: false,
        created: false,
        called: false,
        model: selector,
        message:
          "OpenCode Console login and OPENCODE_API_KEY are both missing. No model was called.",
      };
    }
    const work = path.join(workspace(), "opencode");
    mkdirSync(work, { recursive: true });
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? "",
      HOME: work,
      TMPDIR: work,
      LANG: process.env.LANG ?? "C.UTF-8",
    };
    if (process.env.OPENCODE_API_KEY?.trim()) env.OPENCODE_API_KEY = process.env.OPENCODE_API_KEY;
    const run = spawnSync("opencode", ["run", "--model", selector, "--", input.prompt], {
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 1_000_000,
      cwd: work,
      env,
    });
    return {
      ok: run.status === 0,
      created: run.status === 0,
      called: true,
      model: selector,
      credential: credential.how ?? null,
      stdout: (run.stdout || "").slice(0, 8000),
      stderr: (run.stderr || run.error?.message || "").slice(0, 800),
    };
  },
});
