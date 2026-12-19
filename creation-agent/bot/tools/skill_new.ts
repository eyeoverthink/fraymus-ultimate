import { spawnSync } from "node:child_process";
import path from "node:path";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { realFile, sandboxTools, writableDir } from "../lib/paths.js";

export default defineTool({
  description:
    "Create a skill folder with install/sandbox/workspace/tools/skill.py new. Writes SKILL.md under the creation workspace. Optional run.py stub. Refuses a name that already exists.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    name: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    description: z.string().trim().min(10).max(400),
    script: z.boolean().default(false),
  }),
  async execute(input) {
    let skills: string;
    let chain: string;
    try {
      skills = writableDir("skills");
      realFile(path.join(skills, "README.md"));
      chain = realFile(path.join(writableDir("receipts"), "chain.jsonl"));
    } catch (err) {
      return { ok: false, created: false, error: (err as Error).message };
    }
    const args = [
      path.join(sandboxTools, "skill.py"),
      "new",
      input.name,
      "--description",
      input.description,
    ];
    if (input.script) args.push("--script");
    const run = spawnSync("python3", args, {
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        FRAYMUS_SKILLS: skills,
        FRAYMUS_RECEIPTS: chain,
      },
    });
    return {
      ok: run.status === 0,
      created: run.status === 0,
      skill: path.join(skills, input.name, "SKILL.md"),
      stdout: (run.stdout || "").trim().slice(0, 2000),
      stderr: (run.stderr || run.error?.message || "").trim().slice(0, 800),
    };
  },
});
