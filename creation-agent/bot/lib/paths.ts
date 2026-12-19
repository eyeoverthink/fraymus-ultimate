import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const agentDir = path.resolve(here, "../..");
export const repoRoot = path.resolve(agentDir, "..");
export const ouroborosDir = path.join(repoRoot, "fraymus-ouroboros");
export const sandboxTools = path.join(repoRoot, "install/sandbox/workspace/tools");
export const pythonCall = path.join(agentDir, "bot/lib/ouroboros_call.py");

function inside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

/** Absolute workspace. A relative CREATION_AGENT_WORKSPACE is resolved before any child process sees it. */
export function workspace(): string {
  const raw = process.env.CREATION_AGENT_WORKSPACE?.trim()
    || path.join(os.homedir(), ".cache", "fraymus-creation-agent");
  const dir = path.resolve(raw);
  mkdirSync(dir, { recursive: true });
  const real = realpathSync(dir);
  return real;
}

/**
 * Resolve a workspace-relative path and refuse a symlink whose real
 * destination leaves the workspace. Missing leaves stay under the real parent.
 */
export function underWorkspace(rel: string): string {
  const root = workspace();
  const lexical = path.resolve(root, rel);
  if (!inside(root, lexical)) {
    throw new Error("Path must stay inside the creation workspace");
  }
  let cursor = lexical;
  const missing: string[] = [];
  while (!pathExists(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missing.push(path.basename(cursor));
    cursor = parent;
  }
  let real: string;
  try {
    real = realpathSync(cursor);
  } catch {
    throw new Error("Path escapes the creation workspace");
  }
  if (!inside(root, real)) {
    throw new Error("Path escapes the creation workspace");
  }
  for (const part of missing.reverse()) {
    if (part === "" || part === "." || part === "..") {
      throw new Error("Path must stay inside the creation workspace");
    }
    real = path.join(real, part);
  }
  if (!inside(root, path.resolve(real))) {
    throw new Error("Path escapes the creation workspace");
  }
  return real;
}

function pathExists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/** Create a workspace directory and return its real path. A symlink that leaves the workspace is refused. */
export function writableDir(rel: string): string {
  const dir = underWorkspace(rel);
  mkdirSync(dir, { recursive: true });
  const real = realpathSync(dir);
  if (!inside(workspace(), real)) throw new Error("Path escapes the creation workspace");
  return real;
}

/** Refuse to write through a symlink, then return the real file path. */
export function realFile(file: string): string {
  const root = workspace();
  const target = underWorkspace(path.relative(root, path.resolve(file)));
  try {
    const st = lstatSync(target);
    if (st.isSymbolicLink()) {
      throw new Error("Refusing to write through a symlink");
    }
    const real = realpathSync(target);
    if (!inside(root, real)) throw new Error("Path escapes the creation workspace");
    return real;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return target;
    throw error;
  }
}
