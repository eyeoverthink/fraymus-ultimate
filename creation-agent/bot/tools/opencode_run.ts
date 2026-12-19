import { spawnSync } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { FREE_OPENCODE_IDS, hasCommand, opencodeCredential } from "../lib/gates.js";
import { realFile, writableDir } from "../lib/paths.js";

function opencodeDataDir(): string {
  const base = process.env.XDG_DATA_HOME?.trim()
    || path.join(process.env.HOME || os.homedir(), ".local", "share");
  return path.join(base, "opencode");
}

function isolatedOpencode(): {
  work: string;
  xdgData: string;
  xdgConfig: string;
  xdgState: string;
  xdgCache: string;
  credDir: string;
  auth: string;
  db: string;
} {
  const work = writableDir("opencode");
  const xdgData = writableDir("opencode/xdg-data");
  const xdgConfig = writableDir("opencode/xdg-config");
  const xdgState = writableDir("opencode/xdg-state");
  const xdgCache = writableDir("opencode/xdg-cache");
  const credDir = writableDir("opencode/xdg-data/opencode");
  return {
    work,
    xdgData,
    xdgConfig,
    xdgState,
    xdgCache,
    credDir,
    auth: realFile(path.join(credDir, "auth.json")),
    db: realFile(path.join(credDir, "opencode.db")),
  };
}

function copyAuthFile(source: string, destFile: string): boolean {
  let text: string;
  try {
    const st = lstatSync(source);
    if (!st.isFile() && !st.isSymbolicLink()) return false;
    text = readFileSync(source, "utf8");
  } catch {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("opencode" in parsed)) return false;
  const dest = realFile(destFile);
  writeFileSync(dest, JSON.stringify({ opencode: (parsed as { opencode: unknown }).opencode }), { mode: 0o600 });
  return true;
}

function copyCredentialTable(source: string, destFile: string): boolean {
  let src: DatabaseSync | undefined;
  let dest: DatabaseSync | undefined;
  try {
    const st = lstatSync(source);
    if (!st.isFile() && !st.isSymbolicLink()) return false;
    src = new DatabaseSync(source, { readOnly: true });
    const master = src.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'credential'",
    ).get() as { sql?: string } | undefined;
    if (!master?.sql) return false;
    const cols = src.prepare("PRAGMA table_info(credential)").all() as { name: string }[];
    const names = cols.map((col) => col.name);
    const rows = src.prepare("SELECT * FROM credential").all() as Record<string, unknown>[];
    const kept = rows.filter((row) => names.some((name) => row[name] === "opencode"));
    if (kept.length === 0) return false;
    const destPath = realFile(destFile);
    dest = new DatabaseSync(destPath);
    dest.exec(master.sql);
    const quoted = names.map((name) => `"${name.replaceAll('"', '""')}"`).join(", ");
    const insert = dest.prepare(
      `INSERT INTO credential (${quoted}) VALUES (${names.map(() => "?").join(", ")})`,
    );
    for (const row of kept) {
      insert.run(...names.map((name) => row[name] as string | number | bigint | Uint8Array | null));
    }
    dest.close();
    dest = undefined;
    chmodSync(destPath, 0o600);
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    if (message.includes("escapes") || message.includes("symlink")) throw err;
    return false;
  } finally {
    src?.close();
    dest?.close();
  }
}

/** Copy only the OpenCode provider credential. Other providers and the rest of the home stay behind. */
function installOpencodeCredential(credDir: string, authFile: string, dbFile: string): boolean {
  mkdirSync(credDir, { recursive: true });
  const source = opencodeDataDir();
  const auth = copyAuthFile(path.join(source, "auth.json"), authFile);
  const table = copyCredentialTable(path.join(source, "opencode.db"), dbFile);
  return auth || table;
}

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
    let home: ReturnType<typeof isolatedOpencode>;
    try {
      home = isolatedOpencode();
    } catch (err) {
      return {
        ok: false,
        created: false,
        called: false,
        model: selector,
        message: (err as Error).message || "OpenCode paths leave the creation workspace. No model was called.",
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
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH ?? "",
      HOME: home.work,
      TMPDIR: home.work,
      LANG: process.env.LANG ?? "C.UTF-8",
      XDG_DATA_HOME: home.xdgData,
      XDG_CONFIG_HOME: home.xdgConfig,
      XDG_STATE_HOME: home.xdgState,
      XDG_CACHE_HOME: home.xdgCache,
    };
    if (credential.how === "OPENCODE_API_KEY") {
      env.OPENCODE_API_KEY = process.env.OPENCODE_API_KEY;
    } else {
      let copied = false;
      try {
        copied = installOpencodeCredential(home.credDir, home.auth, home.db);
      } catch (err) {
        return {
          ok: false,
          created: false,
          called: false,
          model: selector,
          message: (err as Error).message || "OpenCode credential path leaves the creation workspace. No model was called.",
        };
      }
      if (!copied) {
        return {
          ok: false,
          created: false,
          called: false,
          model: selector,
          message: "OpenCode login was detected, but its credential could not be copied into the isolated run. No model was called.",
        };
      }
    }
    const run = spawnSync("opencode", ["run", "--model", selector, "--", input.prompt], {
      encoding: "utf8",
      timeout: 180_000,
      maxBuffer: 1_000_000,
      cwd: home.work,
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
