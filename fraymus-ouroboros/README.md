# Fraymus Ouroboros · Duet workspace

Private local-first production workspace: brief → sourced script → editable shots → verified preview → isolated code task. The operator decides what leaves the machine.

## Run

```bash
cd fraymus-ouroboros
python server.py
```

Open the one-time private launch link printed in the terminal (or opened in your browser).

## Modes

- **Plan** — knowledge / skill reads only  
- **Ask** — approve every tool  
- **Supervised** — low-risk tools run; writes / media / MCP / gateway ask  
- **Full Access** — eligible tools in this project run without per-step prompts; Stop cancels further dispatch  

Profiles: `duet`, `dot`, `grok`, `claude` (capability filters, not claims that a vendor app is installed).

## Tests

```bash
python -m pytest -q
```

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

Factory tab in the Duet UI runs these as Claude-profile jobs. Seed JSON lives under `factory/data/`; regenerate with `python scripts/seed_phase2_data.py`.

## Status

Implemented: policy runtime, Synapse import, storyboard renderer, isolated checkouts, versioned recipe tools, Phase 2 factory adapters, Duet UI, runtime permission tests.  
Not claimed: multi-user auth, paid provider subscriptions, automatic AGI, live SVA certification, or Java QuantumServer parity beyond the toy RSI loop.
