# Fraymus Ultimate: Duet and creative media

The strongest first product is a private production workspace: turn a brief into a sourced script,
an editable shot list, a short preview and a tested project, with the operator deciding what leaves
the machine. The admin overlay covers agent jobs and short exports. The separate
[Ouroboros workspace](fraymus-ouroboros/README.md) includes a local shot timeline, export ledger
and isolated coding tasks. These are single-operator applications, not provider subscriptions.

## Try it

1. Rebuild the admin image from this checkout. The agent overlay expects the local tag
   `fraymus-ultimate:agent-tools-skills`; the production image now installs FFmpeg and ffprobe.
   Use the existing agent overlay and a tool-capable Ollama model. Set `ai.agentTools` on.
2. Set `FRAYMUS_WORKSPACE` to the existing absolute Linux host workspace. For a fresh installation
   seed it from `install/sandbox/workspace`. For upgrades, copy just `skills/cinema-director` into
   the mounted `skills` directory; keep custom instructions and existing receipts. The admin mount
   is `/fraymus-workspace`, the sandbox mount is `/work`. The 28 bundled skills are instructions;
   availability of the tools, models, data and external accounts they describe is independent.
3. At `/duet`, turn **Duet on**. Select a profile and permission mode, then **Show tools and skills**
   to see the configured model and eligible tools. This is a configuration view, not a service health
   check. Select a skill to insert its `@name`. For a longer sequence select **Run as a background job**.
4. Try **Dot → Supervised**: “@cinema-director Make a nine-second portrait animatic of a solar
   greenhouse at sunrise. Three shots: wide reveal, pan over seedlings, close-up push. Narrate
   ‘Each morning starts with a little more light.’ Return the verified MP4.” Check each artifact
   in the thread. In a subsequent reply, request a retake using the earlier asset URLs.

## What the agent can do

- **Duet**: all tools the server has enabled, including allowed MCP tools. **Grok Bot**: library,
  research, optional web and read-only MCP. **Dot**: local media, library and skills.
  **Claude**: development tools, library, optional web and allowed MCP; no direct hardware bridge.
  These are job profiles, not claims that a proprietary model or desktop app is installed.
- **Plan** only offers knowledge and skill reads. **Supervised** runs low-risk calls and asks for
  shell commands, Python with network or persistent workspace access, hardware publishes, MCP
  writes, GPU video generation and unknown operations. **Ask** gates every tool call. The server
  filters both schemas and executable handlers. The model cannot grant itself permissions by prompt.
  A denial or expiry does not execute the proposed call. Cancelling stops further agent dispatch;
  work already accepted by another service may continue.
- `duet.allowWeb` controls search and browse tools; `ai.runShell` controls the shell. Neither is a
  network firewall. Keep the sandbox network isolated, MCP allowlists narrow, and admin access
  restricted to trusted operators. Profiles narrow direct tool access, not what an approved script
  or a third-party MCP service can do. The permission selector applies to Duet, **not** ordinary chat.
- Replies allow 6 tool rounds, background jobs 12, both at most 24 attempted calls across completed
  checkpoints and the current run. Jobs are serial. A completed round is checkpointed; a crash
  mid-round can replay work. The job status describes loop completion, not proof of every action:
  review individual tool results, approval receipts and output hashes.
- API: `GET /api/duet/capabilities?profile=dot&mode=supervised` lists configured tools and
  user-invocable skills. `POST /api/duet/messages` takes `text`, `task` (boolean), `profile`
  (`duet`, `grok`, `dot`, `claude`) and `mode` (`plan`, `supervised`, `ask`). Omitted profile and
  mode select Duet / supervised. Profiles and modes are persisted on jobs.

## Models and data boundaries

Profiles use the existing Duet backend by default. To route a specific job to a model such as
Grok or Claude, configure an operator-managed OpenAI-compatible Chat Completions gateway, for
example LiteLLM. Supply `DUET_GATEWAY_URL` (including `/v1`), `DUET_GATEWAY_KEY`, and the matching
server alias `DUET_GROK_MODEL`, `DUET_CLAUDE_MODEL` or `DUET_DOT_MODEL`. Keep keys out of the
workspace, logs, prompts and source control. Provider provisioning and spend limits belong on
the gateway. No direct Anthropic Messages API or vendor account is provisioned here.

The per-job gateway checkbox sends the current prompt, system guidance and eligible schemas to
that model. The API equivalent is the exact configured `gatewayModel` on that job. No prior thread,
automatic workspace instruction block, skill contents or MCP catalog is included. **Approving a
gateway tool permits the call and transmission of its result** (including code output or library
text); there is no separate output-redaction review. Every gateway tool requires approval. Use a
local model for sensitive material. Existing local backend, search, MQTT, MCP and notification
configuration remains independent. Do not expose the single shared thread to untrusted clients.

## Media paths

- `COMFY_URL` and `COMFY_CHECKPOINT` configure existing SDXL image generation. `VOICE_URL`
  targets the Fraymus `/tts` adapter. `AGENT_VISION_MODEL` selects an installed vision helper.
  `AGENT_VIDEO=1` enables video tools in the overlay; rebuild the admin image first.
- `render_video`: CPU FFmpeg; only generated local image and WAV URLs. One active encode per
  admin process, up to six shots (1–10 s each, 30 s total), 24 fps, 1280×720, 720×1280 or
  960×960. Still, pan left/right and push/pull moves, center crop, hard cuts, optional narration.
  Overlong narration is rejected, short narration padded. The server checks H.264 frame count,
  dimensions and optional AAC before returning an MP4 and SHA-256. No external shell is granted.
- `generate_video`: optional text-to-motion, **not** a filter over stills. First test a local
  text-to-video graph in ComfyUI with your installed model, memory budget and output nodes.
  Export it in API format. In the exported JSON replace the positive encoder's `inputs.text`
  value with the literal string `{{prompt}}`, and a sampler's `inputs.seed` or `inputs.noise_seed`
  with the literal string `{{seed}}`. Keep resolution, frame count, model and output paths fixed.
  Use a reviewed local-only graph outside the agent-writable workspace. Set `COMFY_VIDEO_WORKFLOW`
  to its absolute **admin container** path, e.g. `/app/storage/workflows/motion.json`. The graph
  must emit a multi-frame H.264 MP4 ≤64 MiB listed under `videos`, `gifs` or `images` in history
  and downloadable via `/view`. Polling stops after 15 minutes; cancellation does not interrupt
  other ComfyUI jobs or delete output on that server. No model weights or graph are bundled.
- Admin `render_video` remains image-only. To edit a generated MP4, save it locally and use
  **Import** on a shot in [Ouroboros](fraymus-ouroboros/README.md). Its separate CPU renderer
  supports moving or held frames, source in-points, camera keyframes, captions and a WAV track.
  This is a manual handoff; the two applications do not share projects or permissions.

## Competitive priorities

The following are release goals. Current local coverage and remaining gates:

- **Reproducibility:** Ouroboros pins parent, source and script IDs before approval and records
  input/output hashes and encoder versions. Tests cover coordinator restart during an export,
  one budget charge, and denial without dispatch. Still needed: transfer graph/model provenance
  from generation, reconcile remote effects, and bring equivalent recovery to admin.
- **Editing:** Run a selected-shot retake and compare versions in the browser. Measure the
  dispatch-to-playable time, failures and reuse on representative 12 GB hardware. Reusing
  references is not automatic character or style consistency across generations.
- **Software:** Parallel local clones now have independent commits, diffs and check receipts.
  Review them in Code. No PR publisher is wired; require a separate approval tied to the
  reviewed commit if one is added.
- **Routing:** Local two-turn fixtures check a tool call and answer before comparing latency.
  Next: repeat with real projects, opt-in gateway trials, metered costs, intervention rates
  and memory limits. No paid fallback.

1. **First: make results reproducible.** Store immutable project manifests with asset hashes,
   graph/model versions, prompts, seeds, shot order, voice and outputs. Add a job ledger with
   idempotency keys per side effect, project-level budgets, crash recovery, owner-bound approvals
   and a single policy check across chat, jobs and MCP. Gate: restart mid-export without a duplicate
   render or charge; demonstrate that a denied action never executes. Compare the operator experience
   against [Claude Code permission rules](https://code.claude.com/docs/en/permissions).
2. **Media: make one-shot revisions cheap.** Add a storyboard/timeline with clip trimming, still
   and moving inputs, frame references, character/style continuity, keyframes, caption and audio
   tracks, side-by-side variants and shot-only regeneration. [Higgsfield](https://higgsfield.ai/)
   advertises changing a selected moment while preserving the rest; use that as an acceptance test.
   Measure time to first playable preview, failed renders and unchanged-shot reuse on a 12 GB GPU.
3. **Software: isolate parallel jobs.** Give each task an isolated checkout, patch preview,
   runnable tests, logs and a separate review step before a PR. [Codex's sandbox and review flow](https://openai.com/index/introducing-codex/)
   is the reference. Gate: two concurrent changes to one repo produce independent diffs and tests
   with no shared working-tree changes, and neither publishes without explicit permission.
4. **Model quality: route by measured outcomes.** Benchmark local and gateway aliases on a fixed
   set of research, editing and coding tasks. Track valid tool arguments, citation support, verified
   task success, cost, latency and operator interventions. Route by privacy, capabilities, GPU memory
   and budget. Never turn local failure into an automatic paid request.

Suggested release demo: research a public topic, draft a sourced script, render a vertical teaser,
build a landing page in an isolated checkout, run its tests, then approve a single shot revision.
The source list, unaffected assets and code diff should survive the revision unchanged.

## Sources
- [Higgsfield](https://higgsfield.ai/) — video generation and targeted revisions.
- [Claude Code permissions](https://code.claude.com/docs/en/permissions) — allow, ask and deny behavior.
- [Introducing Codex](https://openai.com/index/introducing-codex/) — isolated tasks and verification evidence.
