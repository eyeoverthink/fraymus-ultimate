import { lookup } from "node:dns/promises";
import { realpathSync } from "node:fs";
import http from "node:http";
import https from "node:https";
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

/** Resolve once and return one public address. Every record must be public, and the later socket uses this address. */
async function pinPublicAddress(host: string): Promise<string> {
  const name = host.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (isIP(name)) {
    if (!localPagesAllowed() && hostBlocked(name)) {
      throw new Error("Refusing a loopback, private-network, or metadata URL. Set CREATION_AGENT_ALLOW_LOCAL_PAGES=1 for a trusted local page.");
    }
    return name;
  }
  if (!localPagesAllowed() && hostBlocked(name)) {
    throw new Error("Refusing a loopback, private-network, or metadata URL. Set CREATION_AGENT_ALLOW_LOCAL_PAGES=1 for a trusted local page.");
  }
  const records = await lookup(name, { all: true, verbatim: true });
  if (records.length === 0) {
    throw new Error("Refusing the page because its address could not be pinned.");
  }
  if (!localPagesAllowed() && records.some((record) => hostBlocked(record.address))) {
    throw new Error("Refusing a loopback, private-network, or metadata URL. Set CREATION_AGENT_ALLOW_LOCAL_PAGES=1 for a trusted local page.");
  }
  return records[0].address;
}

function lookupPinned(address: string) {
  const family = isIP(address) === 6 ? 6 : 4;
  return (hostname: string, options: unknown, callback?: (err: NodeJS.ErrnoException | null, address: string, family: number) => void) => {
    const done = typeof options === "function" ? options : callback;
    done?.(null, address, family);
  };
}

function pinnedGet(raw: string, address: string): Promise<{ status: number; location: string | string[] | null }> {
  const url = new URL(raw);
  const lib = url.protocol === "https:" ? https : http;
  const family = isIP(address) === 6 ? 6 : 4;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: { host: url.host, "user-agent": "creation-agent" },
        lookup: lookupPinned(address),
        servername: isIP(url.hostname) ? undefined : url.hostname,
        family,
        timeout: 8000,
      },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0, location: res.headers.location ?? null });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Refusing the page because its address could not be pinned.")));
    req.on("error", () => reject(new Error("Refusing the page because its address could not be pinned.")));
    req.end();
  });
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
  if (!localPagesAllowed() && hostBlocked(url.hostname)) {
    throw new Error("Refusing a loopback, private-network, or metadata URL. Set CREATION_AGENT_ALLOW_LOCAL_PAGES=1 for a trusted local page.");
  }
  return url.href;
}

/** Public http(s) only, unless the operator opts in to trusted local pages. Each redirect hop is pinned to the address just validated. */
export async function publicPageUrl(raw: string): Promise<string> {
  let current = await checkPageUrl(raw);
  if (!current.startsWith("http")) return current;
  for (let hop = 0; hop < 5; hop++) {
    const address = await pinPublicAddress(new URL(current).hostname);
    const res = await pinnedGet(current, address);
    const loc = Array.isArray(res.location) ? res.location[0] : res.location;
    if (res.status < 300 || res.status >= 400 || !loc) return current;
    current = await checkPageUrl(new URL(loc, current).href);
  }
  throw new Error("Too many redirects");
}
