import { spawnSync } from "node:child_process";
import { ouroborosDir, pythonCall, workspace } from "./paths.js";
import { toTree, type Tree } from "./json.js";

/** Run one real Ouroboros entry point. Stdout is the tool result. */
export function callOuroboros(op: string, args: Record<string, unknown>, timeoutMs = 120_000): Tree {
  const run = spawnSync("python3", [pythonCall], {
    input: JSON.stringify({ op, args, workspace: workspace(), ouroboros: ouroborosDir }),
    encoding: "utf8",
    cwd: ouroborosDir,
    env: {
      ...process.env,
      PYTHONPATH: ouroborosDir,
      GIT_AUTHOR_NAME: "creation-agent",
      GIT_AUTHOR_EMAIL: "creation-agent@localhost",
      GIT_COMMITTER_NAME: "creation-agent",
      GIT_COMMITTER_EMAIL: "creation-agent@localhost",
    },
    timeout: timeoutMs,
    maxBuffer: 2_000_000,
  });
  if (run.error) return { ok: false, created: false, error: run.error.message };
  const text = (run.stdout || "").trim();
  try {
    return toTree(JSON.parse(text));
  } catch {
    const detail = (run.stderr || text || "Ouroboros call failed").slice(0, 800);
    return { ok: false, created: false, error: detail };
  }
}
