# Fraymus Ouroboros · Duet workspace

Private local-first production workspace: brief → sourced script → editable shots → verified preview → isolated code task. The operator decides what leaves the machine.

## Run

```bash
cd fraymus-ouroboros
python server.py
```

Open the one-time private launch link printed in the terminal (or opened in your browser).
The page is the agent home: a left rail for Home, Studio, Code, and Factory, a session
list for local projects, and a Needs you column for approvals waiting on this machine.
Use Python 3.12, Pillow, and FFmpeg/ffprobe with libx264 on `PATH`. The built-in
narrator needs Windows PowerShell and System.Speech; elsewhere clear the demo narration
or import a WAV. Direct previews and code tasks do not need an LLM.

## Edit a cut

1. Choose Dot or Duet. Import a JPEG, PNG or MP4 on each shot, or leave the
   illustrated placeholder selected. Files stay in this project (64 MiB per file).
   For generated motion, first save an MP4 from the [admin generation path](../AGENT-STUDIO.md#media-paths).
2. Set **In** in seconds from the start of an MP4 and a separate whole-second shot length.
   Footage must cover the edit. **Hold frame** instead uses a single reference at the in-point.
   Start/end zoom (1–3×) overrides preset zoom; a blank endpoint paired with a number means 1×.
   Clip audio is muted. A single WAV overrides narration. Short audio is padded; long audio fails.
3. Reorder shots, add captions and render. Limits: 1–6 shots, 1–10 s each, 30 s total,
   24 fps, center crop to portrait, landscape or square. The preview shows time from action
   dispatch to first loaded frame (including UI polling). Versions lists encoder time.
4. Choose **Versions → Load board**, edit one shot, then **Render only this edit**.
   This starts from the saved version and ignores changes to other fields after confirmation.
   Use **Render preview** for a reordered sequence or multiple edits. **Compare** opens
   another cut alongside the current one. Matching clips and narration reuse verified blobs.
   Seeds affect illustrated placeholders, not the content of imported footage.

Each export claims one local action. A coordinator restart rejoins its worker by step ID.
If the worker itself is lost, review its receipt before resubmitting. A version pins its
parent, sources and scripts; a retake inherits the selected parent's references. The
renderer records asset, clip, voice-track and output hashes, not the external source graph.

## Code and model selection

`python server.py --repo <trusted-local-checkout>` seeds new tasks from committed HEAD,
without uncommitted edits or a publishing remote. Give parallel jobs different task names.
Reusing a task reopens its checkout. Review the base/head, checks, log or diff in **Code**.
Built-in checks cover Python syntax and local HTML links; project commands require the
separate configured offline Docker runner. No PR is published.

Run `python -m spine.routing <installed-alias> <another-alias>` from this directory
to write `.local/ranking.json`. **Auto · local** uses only matching local model digests.
The probes simulate a tool result and check an exact answer, including one citation fixture;
they do not execute model-proposed tools or contact a gateway. Zero cost means no provider
fee, not zero computation. With only failed scores, select a model manually. An explicit
model or `FRAYMUS_MODEL` overrides automatic selection.

## Modes

- **Plan** — knowledge / skill reads only  
- **Ask** — approve every tool  
- **Supervised** — low-risk tools run; writes / media / MCP / gateway ask  
- **Full Access** — eligible local actions run without per-step prompts; external calls,
  promotion and rollback still require approval. Stop cancels further dispatch.

Profiles: `duet`, `dot`, `grok`, `claude` (capability filters, not claims that a vendor app is installed).
The Tools tab reflects the selected mode and profile. Skill shortcuts insert instructions only.

## Tests

```bash
python -m pytest -q
```

For the optional browser test, install Python Playwright and set `STUDIO_BROWSER`
to a local Chromium/Edge executable with H.264 support. It creates a temporary project.

## Optional Agent SDK planner

```bash
cd agent
npm install
npx agent-sdk validate --dir .
npx agent-sdk tool call prepare_board --dir . --input "{...}"
```

## Phase 2 factory (forge · persona · Hermes · RSI)

Seeded from the uploaded Component Forge / Persona Forge / Verbal Hermes kit and a closed-world RSI toy (Python port of the Java evolve spirit — allowlisted kernels only, no project rewrite):

| Tool | Role |
| --- | --- |
| `list_components` / `compose_components` | Search 100-component catalog; compose a brief |
| `list_personas` / `persona_export` | Canon personas → system prompt or YAML |
| `hermes_kit` / `verbal_brief` | Modelfile + WHAT/WHO/OUTPUT/DONE scripts |
| `rsi_state` / `rsi_evolve` / `rsi_rollback` | Toy evolve cycle; rollback is always operator-gated |

Factory tab jobs use the selected profile. Choose Claude or Duet for the full factory catalog. Seed JSON lives under `factory/data/`; regenerate with `python scripts/seed_phase2_data.py`.

## Status

Implemented: policy runtime, Synapse import, storyboard renderer, isolated checkouts, versioned recipe tools, Phase 2 factory adapters, Duet UI, runtime permission tests.  
Not claimed: multi-user auth, paid provider subscriptions, automatic AGI, live SVA certification, or Java QuantumServer parity beyond the toy RSI loop.
