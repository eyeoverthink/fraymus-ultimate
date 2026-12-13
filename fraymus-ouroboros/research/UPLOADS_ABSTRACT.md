# Upload abstract — 12 Dec 2026 (America/Los_Angeles)

Nine artifacts. Sorted by what they actually are, not by title.

## Product / factory layer (specs + UIs)

| Artifact | What it is | What it is not |
| --- | --- | --- |
| **Fraymus Component Forge Team** (`App.tsx`) | Interactive catalog of ~100 ECS-style components across 10 domains; composition UI; REA/Registry/Prompt Forge/SVA/Publisher/Composer roles; MCP install string for `@eyeoverthink/sva-gate` | Not a running registry server. Scores and “champions” are UI/demo, not measured production evidence |
| **Fraymus Persona Forge** (`App.tsx`) | Persona authoring: canon characters, trait vectors, YAML + system prompts, portrait canvas, team assembly | Not authenticated agency identities. Fiction + prompt packaging |
| **Verbal Kit Hermes Modelfile** (`App.tsx`) | Build-team Modelfile (`FROM hermes3`) + WHAT/WHO/OUTPUT/DONE/CONSTRAINT scripts; Studio vs Agency split; full feature wishlists for both apps | Spec / briefing kit. Most Studio/Agency features listed are requirements, not implemented code in this package |
| **Learning Agent Dynamic Not** (`App.tsx`) | Browser lab: emoji/Hebbian learn, Babel rules, FlyGNN neuropil demo, skill hashing with banned-exec denylist | Local demo of learning metaphors. Not a deployed learning agent |

## Runtime / RSI / emotion (code + portals)

| Artifact | What it is | What it is not |
| --- | --- | --- |
| **OuroborosQuantumServer.java** | Loopback HTTP RSI toy: mutates a fixed `computeSeries` kernel with 3 string transforms, compiles **in memory**, times fitness, ledger + emotion hooks; hardened bind to `127.0.0.1` | Does **not** rewrite project source. Name “quantum” is branding. Self-comment says toy kernel only |
| **Ouroboros WASM / JIT Portal** (HTML) | Visual WASM assembler/hot-swap demo: emits small WASM bytes, mounts kernel, fossil archive, syscall-style log UI | Browser simulation / visualization. Not a production container runtime |
| **Embodied 256 CTRNN Portal v23** (HTML) | 256-neuron, 18-phase CTRNN sim at 60 Hz Euler; HUD; optional ESP32-CAM USB hook sketched | Research / embodiment demo. Not a verified robot controller |
| **flyGnn-final…** (HTML) | React artifact UI around FlyGNN-style neuropils, Hebbian training, measure/train panels, JSONL export | Demo/training cockpit. Not the arXiv FlyGM MuJoCo stack by itself |
| **obsidian-micro-emotional-detection** (HTML) | Bundled React artifact (minified) for micro-emotional / PAD-style detection UI | Frontend artifact; needs live model/backend wiring to be a product |

## Shared themes across all of them

1. **Studio ≠ Agency** — creation vs orchestration, handoffs via receipts  
2. **Human promotion gate** — RSI/evolver must not rewrite rules/tests/auth without operator click  
3. **Components + personas + skills** — inventory, compose, version, evidence  
4. **Local-first / free-first** — Ollama, receipts, degrade paths  
5. **Biology metaphors** — fly neuropils, CTRNN, emotion engines as inductive bias / UI, not proof of AGI  

## Relation to current Fraymus Ouroboros Duet goal

Already shipped in `fraymus-ouroboros/`: local Duet server, policy modes (plan/ask/supervised/full), storyboard→verified MP4, isolated coding checkouts, declarative tool recipes, SDK planner adapter.

These uploads mostly **specify the larger factory** (100 components, persona forge, verbal kit, RSI toy, embodied/Fly demos). They are inputs for **Phase 2**, not reasons to discard Phase 1.

## Phase 2 wiring (done)

Integrated into `fraymus-ouroboros` (not the raw Clippy UIs):

- `factory/forge.py` + `factory/data/forge_components.json`
- `factory/persona.py` + `factory/data/personas.json`
- `factory/hermes.py` + `factory/data/hermes_kit.json`
- `factory/rsi.py` (allowlisted Python RSI; state under `REA/rsi/`)
- Tools + Factory UI tab + `tests/test_phase2_factory.py`

Deferred: FlyGNN/CTRNN/WASM portals, Java server binary, emotion HTML productization.
