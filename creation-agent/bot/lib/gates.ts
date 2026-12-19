import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { agentDir } from "./paths.js";

export const FREE_OPENCODE_IDS = [
  "big-pickle",
  "muse-ember-1.1-free",
  "tidepool-alpha-free",
  "iceman-free",
  "deepseek-v4.1-flash-free",
  "flint-v1.1-free",
  "hy4-flash-free",
  "mimo-v2.6-flash-free",
  "nemotron-3.5-lightning-free",
  "nemotron-3.5-super-vl-free",
  "subq-savant-1.4-free",
  "jev-1.13-free",
] as const;

export type FreeOpencodeId = (typeof FREE_OPENCODE_IDS)[number];

export function hasCommand(name: string): boolean {
  const found = spawnSync("which", [name], { encoding: "utf8" });
  return found.status === 0 && found.stdout.trim().length > 0;
}

export function tsxCli(): string | null {
  const candidates = [
    path.join(agentDir, "node_modules/tsx/dist/cli.mjs"),
    path.join(agentDir, "node_modules/@grok/agent-sdk/node_modules/tsx/dist/cli.mjs"),
  ];
  for (const file of candidates) if (existsSync(file)) return file;
  try {
    const require = createRequire(path.join(agentDir, "node_modules/@grok/agent-sdk/package.json"));
    return require.resolve("tsx/dist/cli.mjs");
  } catch {
    return null;
  }
}

/** Console login shows free opencode/ models. The API key is the other documented credential. */
export function opencodeCredential(): { present: boolean; how?: string; detail?: string } {
  if (process.env.OPENCODE_API_KEY?.trim()) return { present: true, how: "OPENCODE_API_KEY" };
  const listed = spawnSync("opencode", ["models"], { encoding: "utf8", timeout: 20_000 });
  const text = `${listed.stdout || ""}\n${listed.stderr || ""}`;
  if (FREE_OPENCODE_IDS.some((id) => text.includes(`opencode/${id}`))) {
    return { present: true, how: "console-login" };
  }
  const detail = listed.error?.message || text.trim().slice(0, 400);
  return { present: false, detail };
}
