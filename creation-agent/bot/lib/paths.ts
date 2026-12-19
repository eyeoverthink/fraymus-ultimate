import { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const agentDir = path.resolve(here, "../..");
export const repoRoot = path.resolve(agentDir, "..");
export const ouroborosDir = path.join(repoRoot, "fraymus-ouroboros");
export const sandboxTools = path.join(repoRoot, "install/sandbox/workspace/tools");
export const pythonCall = path.join(here, "ouroboros_call.py");

/** Local files for this agent. Outside the git checkout. */
export function workspace(): string {
  const dir =
    process.env.CREATION_AGENT_WORKSPACE?.trim() ||
    path.join(os.homedir(), ".cache", "fraymus-creation-agent");
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function underWorkspace(rel: string): string {
  const root = path.resolve(workspace());
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error("Path must stay inside the creation workspace");
  }
  return target;
}
