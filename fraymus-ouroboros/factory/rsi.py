"""Ouroboros RSI toy: closed-world kernel mutations with ledger + human rollback.

Mirrors the uploaded Java OuroborosQuantumServer spirit without claiming AGI:
three fixed string transforms on a toy series kernel, in-memory compile via
exec of a vetted candidate set only (source must match an allowlisted hash
after mutation), timing fitness, state + ledger under REA/rsi/.
"""
from __future__ import annotations

import hashlib
import json
import math
import time
from pathlib import Path
from typing import Callable

SPECS = {
    "rsi_state": "{} Read RSI genome generation, fitness, and ledger tail.",
    "rsi_evolve": "{} Run one closed-world evolve cycle (mutate → verify → keep if better).",
    "rsi_rollback": "{generation:int} Restore a prior ledger generation (operator gate).",
}

PHI = 1.618033988749895
EPSILON = 1e-9
GEN0 = '''
def compute_series(n):
    total = 0.0
    for k in range(1, n + 1):
        term = math.pow(k, 2) + k
        total += term
    return total
'''.strip()

# Only these exact sources may ever execute.
ALLOWLIST = {
    GEN0,
    GEN0.replace("math.pow(k, 2)", "((float(k) * k))"),
    GEN0.replace(
        "term = math.pow(k, 2) + k\n        total += term",
        "total += ((float(k) * k) + k)",
    ),
    '''
def compute_series(n):
    d = float(n)
    return (d * (d + 1.0) * (d + 2.0)) / 3.0
'''.strip(),
}


def dump(obj) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def sha(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def rsi_dir(root: Path) -> Path:
    path = root / "REA" / "rsi"
    path.mkdir(parents=True, exist_ok=True)
    return path


def load_state(root: Path) -> dict:
    path = rsi_dir(root) / "state.json"
    if not path.exists():
        state = {
            "generation": 0,
            "source": GEN0,
            "hash": sha(GEN0),
            "fitness": 0.0,
            "baseline_ns": 0.0,
            "history": [],
        }
        save_state(root, state)
        return state
    return json.loads(path.read_text("utf8"))


def save_state(root: Path, state: dict) -> None:
    path = rsi_dir(root) / "state.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(dump(state), "utf8")
    tmp.replace(path)


def append_ledger(root: Path, event: dict) -> None:
    with (rsi_dir(root) / "ledger.jsonl").open("a", encoding="utf8") as fh:
        fh.write(dump(event) + "\n")


def expected(n: int) -> float:
    return (n * (n + 1) * (n + 2)) / 3.0


def compile_kernel(source: str):
    if source not in ALLOWLIST:
        raise ValueError("Candidate source is outside the RSI allowlist")
    ns = {"math": math}
    compiled = compile(source, "<rsi-kernel>", "exec")
    exec(compiled, ns, ns)  # noqa: S102 — allowlisted source only
    fn = ns.get("compute_series")
    if not callable(fn):
        raise ValueError("Kernel missing compute_series")
    return fn


def evaluate(source: str, baseline_ns: float) -> dict:
    fn = compile_kernel(source)
    for n in (1, 10, 100, 1000, 5000):
        got = float(fn(n))
        if abs(got - expected(n)) > EPSILON or math.isnan(got):
            return {"ok": False, "fitness": 0.0, "reason": f"failed at n={n}", "ns": 0.0}
    for _ in range(30):
        fn(2000)
    runs = 80
    start = time.perf_counter_ns()
    for _ in range(runs):
        fn(5000)
    avg = (time.perf_counter_ns() - start) / runs
    base = baseline_ns if baseline_ns > 0 else avg
    ent = len(set(source)) / max(1, len(source))
    elegance = PHI ** (-ent * 10)
    speedup = base / max(1.0, avg)
    return {"ok": True, "fitness": speedup * elegance, "ns": avg, "speedup": speedup, "baseline_ns": base}


def mutate(source: str) -> list[tuple[str, str]]:
    alpha = source.replace("math.pow(k, 2)", "((float(k) * k))")
    beta = source.replace(
        "term = math.pow(k, 2) + k\n        total += term",
        "total += ((float(k) * k) + k)",
    )
    gamma = '''
def compute_series(n):
    d = float(n)
    return (d * (d + 1.0) * (d + 2.0)) / 3.0
'''.strip()
    return [("alpha", alpha), ("beta", beta), ("gamma", gamma)]


def execute(root: Path, name: str, args: dict, cancelled: Callable[[], bool]) -> dict:
    if cancelled():
        raise ValueError("Cancelled")
    if not isinstance(args, dict):
        raise ValueError("Args must be an object")
    state = load_state(root)

    if name == "rsi_state":
        ledger_path = rsi_dir(root) / "ledger.jsonl"
        tail = []
        if ledger_path.exists():
            lines = ledger_path.read_text("utf8").splitlines()[-12:]
            tail = [json.loads(line) for line in lines]
        return {
            "generation": state["generation"],
            "hash": state["hash"],
            "fitness": state["fitness"],
            "baseline_ns": state["baseline_ns"],
            "history": state.get("history", [])[-8:],
            "ledger_tail": tail,
            "note": "Toy closed-world RSI. Does not rewrite project source.",
        }

    if name == "rsi_evolve":
        if state["fitness"] <= 0:
            bootstrap = evaluate(state["source"], 0.0)
            if not bootstrap["ok"]:
                raise ValueError("Genesis kernel failed gauntlet")
            state["fitness"] = bootstrap["fitness"]
            state["baseline_ns"] = bootstrap["baseline_ns"]
            append_ledger(root, {
                "ts": int(time.time()),
                "type": "GENESIS",
                "generation": 0,
                "fitness": state["fitness"],
                "hash": state["hash"],
            })
        best = None
        trials = []
        for branch, src in mutate(state["source"]):
            if cancelled():
                raise ValueError("Cancelled")
            if src == state["source"]:
                continue
            result = evaluate(src, state["baseline_ns"])
            trial = {"branch": branch, "hash": sha(src), **result}
            trials.append(trial)
            append_ledger(root, {
                "ts": int(time.time()),
                "type": "TRIAL",
                "branch": branch,
                "ok": result["ok"],
                "fitness": result["fitness"],
                "hash": trial["hash"],
            })
            if result["ok"] and (best is None or result["fitness"] > best["fitness"]):
                best = {**trial, "source": src}
        kept = False
        if best and best["fitness"] > state["fitness"]:
            snap = {
                "generation": state["generation"],
                "source": state["source"],
                "hash": state["hash"],
                "fitness": state["fitness"],
            }
            history = list(state.get("history", []))
            history.append(snap)
            state = {
                "generation": state["generation"] + 1,
                "source": best["source"],
                "hash": best["hash"],
                "fitness": best["fitness"],
                "baseline_ns": state["baseline_ns"],
                "history": history[-32:],
            }
            save_state(root, state)
            append_ledger(root, {
                "ts": int(time.time()),
                "type": "PROMOTE_AUTO",
                "generation": state["generation"],
                "fitness": state["fitness"],
                "hash": state["hash"],
                "branch": best["branch"],
            })
            kept = True
        else:
            save_state(root, state)
            append_ledger(root, {
                "ts": int(time.time()),
                "type": "HOLD",
                "generation": state["generation"],
                "fitness": state["fitness"],
            })
        return {
            "kept": kept,
            "generation": state["generation"],
            "fitness": state["fitness"],
            "hash": state["hash"],
            "trials": [{k: v for k, v in t.items() if k != "source"} for t in trials],
        }

    if name == "rsi_rollback":
        generation = args.get("generation")
        if type(generation) is not int or generation < 0:
            raise ValueError("generation must be a non-negative int")
        history = state.get("history", [])
        match = next((h for h in reversed(history) if h["generation"] == generation), None)
        if not match and state["generation"] == generation:
            return {"generation": generation, "hash": state["hash"], "status": "already_active"}
        if not match:
            raise ValueError("Generation not in history")
        # Push current onto history before restore
        history = list(history)
        history.append({
            "generation": state["generation"],
            "source": state["source"],
            "hash": state["hash"],
            "fitness": state["fitness"],
        })
        state = {
            "generation": match["generation"],
            "source": match["source"],
            "hash": match["hash"],
            "fitness": match["fitness"],
            "baseline_ns": state["baseline_ns"],
            "history": history[-32:],
        }
        save_state(root, state)
        append_ledger(root, {
            "ts": int(time.time()),
            "type": "ROLLBACK",
            "generation": state["generation"],
            "hash": state["hash"],
            "fitness": state["fitness"],
        })
        return {"generation": state["generation"], "hash": state["hash"], "fitness": state["fitness"], "status": "restored"}

    raise ValueError(f"Unknown rsi tool: {name}")
