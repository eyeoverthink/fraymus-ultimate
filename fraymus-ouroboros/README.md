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

## Status

Implemented: policy runtime, Synapse import, storyboard renderer, isolated checkouts, versioned recipe tools, Duet UI, runtime permission tests.  
Not claimed: multi-user auth, paid provider subscriptions, automatic AGI, or live SVA certification.
