---
name: deep-research-crawl4ai
description: Evidence-first deep research with SearXNG search, Crawl4AI extraction, Browserless and local Playwright; no sources means no report.
---

# Skill: deep research (evidence first)

## Tools
- **Search:** `web_search` (admin tool; SearXNG on the host). Several focused queries beat one broad one.
- **Read a page:** `browse_url` (admin tool). In the Spine, Crawl4AI (host :11235, token-protected) turns pages into clean
  markdown and Browserless (:3002, token-protected) renders JS-heavy pages; the Mirror's deep research uses them. The sandbox cannot call them.
- **In your sandbox:** Playwright + headless Chromium and `python3 /work/tools/shot.py URL out.png` over the open internet,
  for pages the admin tools cannot render or when you need a screenshot as evidence.

## Workflow
1. Recall first (`mcp__hindsight__recall`): what is already known?
2. Plan 3-6 sub-questions. Search each; open the best primary sources (official docs, papers, filings), not just snippets.
3. Extract quotes with URL and date into /work/research/<topic>/notes.md as you go.
4. Write the report: every claim cites a source you actually opened. Mark conflicts and unknowns.
5. Receipt the report (`receipts.py log`) and retain the key verified findings (@hindsight-memory).

## Rules
- No search results or no readable sources = no report: say what failed. Never fill gaps from memory as if sourced.
- Respect robots and logins; do not bypass paywalls or captchas. Do not curl Crawl4AI/Browserless from the shell (fenced off).
