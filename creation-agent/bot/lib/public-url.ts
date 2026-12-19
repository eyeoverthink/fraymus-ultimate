import { lookup } from "node:dns/promises";
import { realpathSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { workspace } from "./paths.js";

const blocked = new BlockList();
blocked.addSubnet("0.0.0.0", 8, "ipv4");
blocked.addSubnet("10.0.0.0", 8, "ipv4");
blocked.addSubnet("100.64.0.0", 10, "ipv4");
blocked.addSubnet("127.0.0.0", 8, "ipv4");
blocked.addSubnet("169.254.0.0", 16, "ipv4");
blocked.addSubnet("172.16.0.0", 12, "ipv4");
blocked.addSubnet("192.0.0.0", 24, "ipv4");
blocked.addSubnet("192.168.0.0", 16, "ipv4");
blocked.addSubnet("198.18.0.0", 15, "ipv4");
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("fc00::", 7, "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");

const metadataHosts = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "metadata.google.com",
]);

export function localPagesAllowed(): boolean {
  return process.env.CREATION_AGENT_ALLOW_LOCAL_PAGES === "1";
}

function hostBlocked(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (metadataHosts.has(name) || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal")) {
    return true;
  }
  const family = isIP(name);
  if (family === 4 && blocked.check(name, "ipv4")) return true;
  if (family === 6 && blocked.check(name, "ipv6")) return true;
  return false;
}

async function resolvesPrivate(host: string): Promise<boolean> {
  const name = host.replace(/^\[|\]$/g, "");
  if (isIP(name)) return hostBlocked(name);
  const records = await lookup(name, { all: true, verbatim: true });
  if (records.length === 0) return true;
  return records.some((record) => hostBlocked(record.address));
}

function fileInsideWorkspace(url: URL): string {
  const file = fileURLToPath(url);
  const real = realpathSync(file);
  const root = workspace();
  const rel = path.relative(root, real);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("File URL escapes the creation workspace");
  }
  return pathToFileURL(real).href;
}

async function checkPageUrl(raw: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid URL");
  }
  if (url.username || url.password) throw new Error("URLs with credentials are refused");
  if (url.protocol === "file:") {
    if (!localPagesAllowed()) {
      throw new Error("Local pages need CREATION_AGENT_ALLOW_LOCAL_PAGES=1");
    }
    return fileInsideWorkspace(url);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("URL must be http or https");
  }
  if (!localPagesAllowed()) {
    const host = url.hostname;
    if (hostBlocked(host) || await resolvesPrivate(host)) {
      throw new Error("Refusing a loopback, private-network, or metadata URL. Set CREATION_AGENT_ALLOW_LOCAL_PAGES=1 for a trusted local page.");
    }
  }
  return url.href;
}

function refusal(err: unknown): boolean {
  const message = err instanceof Error ? err.message : "";
  return /Refusing|credentials|Invalid URL|Local pages|escapes|must be http|Too many redirects/.test(message);
}

/** Public http(s) only, unless the operator opts in to trusted local pages. Redirect hops are checked too. */
export async function publicPageUrl(raw: string): Promise<string> {
  let current = await checkPageUrl(raw);
  if (!current.startsWith("http")) return current;
  for (let hop = 0; hop < 5; hop++) {
    try {
      const res = await fetch(current, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(8000) });
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => undefined);
      if (res.status < 300 || res.status >= 400 || !loc) return current;
      current = await checkPageUrl(new URL(loc, current).href);
    } catch (err) {
      if (refusal(err)) throw err;
      return current;
    }
  }
  throw new Error("Too many redirects");
}
