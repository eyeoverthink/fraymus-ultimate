# Maestro's skills

Your persistent skill library. `/work` (also `/workspace`) survives every sandbox run; the rest of the container is
read-only and thrown away. Load a skill before using it: in chat, the user's `@skill-name` loads it before you answer, and `read_skill(name)`
loads one on demand; in a shell, `python3 /work/tools/skill.py load <name>`. House rules: /work/AGENTS.md.

| Skill | What it does |
|---|---|
| [skill-creator](skill-creator/SKILL.md) | Create a new instructions-only skill the user can call with @name |
| [skill-authoring](skill-authoring/SKILL.md) | Create, test and register a new skill or reusable script (do this when you solve something twice) |
| [self-install](self-install/SKILL.md) | Install Python packages, npm tools and binaries yourself so they persist in /work/tools |
| [video-creation](video-creation/SKILL.md) | Voiceover (Piper), captions (faster-whisper), title cards and MP4s with ffmpeg, all offline |
| [web-builder](web-builder/SKILL.md) | Build a Vite or single-file site, check it in headless Chromium, deploy to Vercel |
| [github-ops](github-ops/SKILL.md) | Clone, branch, commit, push and open PRs with the scoped GitHub token |
| [fraymus-suite](fraymus-suite/SKILL.md) | Map of the Fraymus Ultimate platform and what the sandbox can and cannot reach |
| [hindsight-memory](hindsight-memory/SKILL.md) | Shared long-term memory (bank fraymus): recall, retain, reflect via admin MCP tools |
| [creative-media](creative-media/SKILL.md) | ComfyUI, Speaches, offline Blender bpy + FFmpeg worker vs make_video.py; 12 GB GPU rule |
| [deep-research-crawl4ai](deep-research-crawl4ai/SKILL.md) | Evidence-first research with SearXNG, Crawl4AI, Browserless and Playwright |
| [training-unsloth](training-unsloth/SKILL.md) | Unsloth CUDA fine-tuning behind the Mirror 008-G evidence gate; 12 GB GPU rule |

## Built-in tools (/work/tools)
- `python3 /work/tools/skill.py list | check | load NAME | run NAME | new NAME --description "..."` — skills use the Scott-Studio SKILL.md format (kebab-case folder, YAML frontmatter `name` + `description`); every load/run is receipted with the SKILL.md SHA-256.
- `python3 /work/tools/receipts.py log --action NAME --in INPUT --out FILE` / `verify` / `tail` — SHA-256 receipt chain in /work/receipts/chain.jsonl. Log every artifact you create for the user.
- `python3 /work/tools/scheduler.py add NAME --cmd "..." --every 3600` (or `--cron "0 9 * * *"`) / `list` / `run NAME` / `tick` — recurring jobs; the host runs `tick` every minute.
- `python3 /work/tools/shot.py URL out.png` — headless Chromium screenshot + page title + console errors.
- `python3 /work/tools/make_video.py --text "..." --title "..." --out /work/videos/x.mp4` — narrated, captioned MP4.

## Limits that are real
Every run is a fresh container: read-only system, user `nobody`, no capabilities, no Docker, no access to the
server's databases (MySQL, Redis), the admin app or the Supply/Spine/Media/Train stacks (fenced off on purpose; see
@fraymus-suite). Hindsight memory and media generation reach you as admin tools instead. Each run has a time limit, so keep jobs short or use the scheduler.
You have the internet. Secrets live only in /work/.secrets (never print them, never commit them).
