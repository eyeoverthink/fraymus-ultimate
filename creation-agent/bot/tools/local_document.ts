import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { defineTool } from "@grok/agent-sdk/tools";
import * as z from "zod/v4";
import { realFile, sandboxTools, underWorkspace } from "../lib/paths.js";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => {
    if (ch === "&") return "&amp;";
    if (ch === "<") return "&lt;";
    if (ch === ">") return "&gt;";
    if (ch === '"') return "&quot;";
    return "&#39;";
  });
}

export default defineTool({
  description:
    "Write a self-contained HTML report under the local docs folder and, when Playwright Chromium is installed, print it to PDF the way the local-documents skill does. No CDN. HTML is still written when PDF is unavailable.",
  execution: "server",
  effect: "write",
  inputSchema: z.object({
    topic: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    title: z.string().trim().min(1).max(160),
    body: z.string().trim().min(1).max(20_000),
    pdf: z.boolean().default(true),
  }),
  async execute(input) {
    let dir: string;
    let htmlPath: string;
    let pdfPath: string;
    let receipts: string;
    try {
      dir = underWorkspace(path.join("docs", input.topic));
      mkdirSync(dir, { recursive: true });
      dir = realpathSync(dir);
      htmlPath = realFile(path.join(dir, "index.html"));
      pdfPath = realFile(path.join(dir, "index.pdf"));
      receipts = underWorkspace("receipts");
      mkdirSync(receipts, { recursive: true });
      receipts = realpathSync(receipts);
    } catch (err) {
      return { ok: false, created: false, error: (err as Error).message };
    }
    const paragraphs = input.body
      .split(/\n{2,}/)
      .map((part) => `<p>${escapeHtml(part).replaceAll("\n", "<br/>")}</p>`)
      .join("\n");
    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(input.title)}</title>
<style>
@page { size: A4; margin: 16mm }
body { font: 16px/1.45 Georgia, serif; color: #12151a; }
h1 { font-size: 28px; }
.brand { letter-spacing: .14em; text-transform: uppercase; font: 12px sans-serif; }
p, table { break-inside: avoid; }
</style>
</head>
<body>
<p class="brand">Fraymus</p>
<h1>${escapeHtml(input.title)}</h1>
${paragraphs}
</body>
</html>
`;
    writeFileSync(htmlPath, html, "utf8");
    const sha256 = createHash("sha256").update(html).digest("hex");
    let pdf: string | null = null;
    let pdfError: string | undefined;
    if (input.pdf) {
      const code = `from playwright.sync_api import sync_playwright
p = sync_playwright().start()
b = p.chromium.launch()
g = b.new_page()
g.goto(${JSON.stringify(pathToFileURL(htmlPath).href)})
g.pdf(path=${JSON.stringify(pdfPath)}, format="A4", print_background=True)
b.close()
p.stop()
`;
      const printed = spawnSync("python3", ["-c", code], { encoding: "utf8", timeout: 60_000 });
      if (printed.status === 0) pdf = pdfPath;
      else pdfError = (printed.stderr || printed.error?.message || "Playwright Chromium is not available").slice(0, 500);
    }
    const receipt = spawnSync(
      "python3",
      [path.join(sandboxTools, "receipts.py"), "log", "--action", `doc:${input.topic}`, "--out", htmlPath],
      {
        encoding: "utf8",
        timeout: 20_000,
        env: {
          ...process.env,
          FRAYMUS_RECEIPTS: path.join(receipts, "chain.jsonl"),
        },
      }
    );
    return {
      ok: true,
      created: true,
      html: htmlPath,
      sha256,
      pdf,
      pdfError: pdfError ?? null,
      receipt: receipt.status === 0 ? (receipt.stdout || "").trim().slice(0, 500) : null,
      receiptError: receipt.status === 0 ? null : (receipt.stderr || receipt.error?.message || "").slice(0, 400),
    };
  },
});
