import { spawnSync } from "node:child_process";
import path from "node:path";
import { toTree, type Tree } from "./json.js";
import { repoRoot, workspace } from "./paths.js";
import { tsxCli } from "./gates.js";

const entries = {
  image: "generate_image.ts",
  speech: "voice.ts",
  video: "render_video.ts",
  motion: "generate_video.ts",
} as const;

export type AdminEntry = keyof typeof entries;

function script(entry: AdminEntry): string {
  const file = path.join(repoRoot, "admin/app/utils/agent_tools", entries[entry]);
  return `
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
const args = JSON.parse(readFileSync(0, "utf8"));
const dir = process.env.AGENT_MEDIA_DIR;
const save = async (bytes, ext) => {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "created." + ext);
  await writeFile(file, bytes);
  return { url: "/api/agent-media/created." + ext, path: file };
};
let raw;
if (${JSON.stringify(entry)} === "image") {
  if (!process.env.COMFY_URL) throw new Error("COMFY_URL is not set");
  const { generateImage } = await import(${JSON.stringify(file)});
  raw = await generateImage(args, {
    baseUrl: process.env.COMFY_URL,
    checkpoint: process.env.COMFY_CHECKPOINT || undefined,
    save: (png) => save(png, "png"),
  });
} else if (${JSON.stringify(entry)} === "speech") {
  if (!process.env.VOICE_URL) throw new Error("VOICE_URL is not set");
  const { synthesizeAudioTool } = await import(${JSON.stringify(file)});
  raw = await synthesizeAudioTool(args, { baseUrl: process.env.VOICE_URL, save: (wav) => save(wav, "wav") });
} else if (${JSON.stringify(entry)} === "video") {
  const { renderVideo } = await import(${JSON.stringify(file)});
  raw = await renderVideo(args, undefined, dir);
} else {
  if (!process.env.COMFY_URL || !process.env.COMFY_VIDEO_WORKFLOW) throw new Error("ComfyUI video workflow is not set");
  const { generateVideo } = await import(${JSON.stringify(file)});
  raw = await generateVideo(args, {
    baseUrl: process.env.COMFY_URL,
    workflowFile: process.env.COMFY_VIDEO_WORKFLOW,
    dir,
  });
}
let content = raw && raw.content;
try { content = JSON.parse(content); } catch { /* keep the string */ }
process.stdout.write(JSON.stringify({ ok: Boolean(raw && raw.ok), summary: raw && raw.summary, content }));
`;
}

/** Call an admin creator only after the tool has checked its env gate. */
export function callAdmin(entry: AdminEntry, args: Record<string, unknown>): Tree {
  const tsx = tsxCli();
  if (!tsx) {
    return {
      ok: false,
      created: false,
      configured: true,
      message: "tsx is not available, so the admin module was not loaded. Nothing was sent.",
    };
  }
  const run = spawnSync(process.execPath, [tsx, "--input-type=module", "-e", script(entry)], {
    input: JSON.stringify(args),
    encoding: "utf8",
    cwd: repoRoot,
    env: { ...process.env, AGENT_MEDIA_DIR: path.join(workspace(), "agent-media") },
    timeout: entry === "motion" ? 900_000 : 180_000,
    maxBuffer: 2_000_000,
  });
  if (run.error) return { ok: false, created: false, error: run.error.message };
  const text = (run.stdout || "").trim();
  try {
    const parsed = toTree(JSON.parse(text));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? { created: true, ...parsed }
      : { ok: false, created: false, error: "Admin tool returned a non-object" };
  } catch {
    return {
      ok: false,
      created: false,
      error: (run.stderr || text || "Admin tool failed").slice(0, 800),
    };
  }
}
