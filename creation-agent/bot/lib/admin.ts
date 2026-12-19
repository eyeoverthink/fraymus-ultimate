import { spawnSync } from "node:child_process";
import path from "node:path";
import { toTree, type Tree } from "./json.js";
import { repoRoot, writableDir } from "./paths.js";
import { tsxCli } from "./gates.js";

const entries = {
  image: "generate_image.ts",
  speech: "voice.ts",
  video: "render_video.ts",
  motion: "generate_video.ts",
} as const;

export type AdminEntry = keyof typeof entries;

function timeoutFor(entry: AdminEntry): number {
  if (entry === "motion") return 900_000;
  // ComfyUI's image deadline is 300s, then the view download and save still have to finish.
  if (entry === "image") return 420_000;
  return 180_000;
}

function script(entry: AdminEntry): string {
  const file = path.join(repoRoot, "admin/app/utils/agent_tools", entries[entry]);
  const media = path.join(repoRoot, "admin/app/utils/agent_media.ts");
  return `
import { readFileSync } from "node:fs";
import path from "node:path";
const args = JSON.parse(readFileSync(0, "utf8"));
const dir = process.env.AGENT_MEDIA_DIR;
const { saveMedia } = await import(${JSON.stringify(media)});
const saved = { path: null, url: null };
const save = async (bytes, ext) => {
  const stored = await saveMedia(bytes, ext, dir);
  saved.path = stored.path;
  saved.url = stored.url;
  return { url: stored.url, path: stored.path };
};
const mediaFile = (url) => {
  if (typeof url !== "string") return null;
  const name = url.split("/").pop();
  if (!name || !/^\\d{8}-[a-f0-9]{16}\\.(png|jpg|webp|wav|mp4)$/.test(name)) return null;
  return path.join(dir, name);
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
let localPath = saved.path;
if (!localPath && content && typeof content === "object") {
  localPath = mediaFile(content.video_url || content.audio_url || content.image_url || content.url);
}
process.stdout.write(JSON.stringify({
  ok: Boolean(raw && raw.ok),
  summary: raw && raw.summary,
  content,
  path: localPath,
  url: saved.url,
}));
`;
}

/** Call an admin creator only after the tool has checked its env gate. */
export function callAdmin(
  entry: AdminEntry,
  args: Record<string, unknown>,
  envExtra: Record<string, string> = {},
): Tree {
  const tsx = tsxCli();
  if (!tsx) {
    return {
      ok: false,
      created: false,
      configured: true,
      message: "tsx is not available, so the admin module was not loaded. Nothing was sent.",
    };
  }
  let mediaDir: string;
  try {
    mediaDir = writableDir("agent-media");
  } catch (err) {
    return { ok: false, created: false, error: (err as Error).message };
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AGENT_MEDIA_DIR: mediaDir,
    ...envExtra,
  };
  if (entry === "motion" && env.COMFY_VIDEO_WORKFLOW?.trim()) {
    env.COMFY_VIDEO_WORKFLOW = path.resolve(env.COMFY_VIDEO_WORKFLOW.trim());
  }
  const run = spawnSync(process.execPath, [tsx, "--input-type=module", "-e", script(entry)], {
    input: JSON.stringify(args),
    encoding: "utf8",
    cwd: repoRoot,
    env,
    timeout: timeoutFor(entry),
    maxBuffer: 2_000_000,
  });
  if (run.error) return { ok: false, created: false, error: run.error.message };
  const text = (run.stdout || "").trim();
  try {
    const parsed = toTree(JSON.parse(text));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, created: false, error: "Admin tool returned a non-object" };
    }
    return { ...parsed, created: parsed.ok === true, path: parsed.path ?? null };
  } catch {
    return {
      ok: false,
      created: false,
      error: (run.stderr || text || "Admin tool failed").slice(0, 800),
    };
  }
}
