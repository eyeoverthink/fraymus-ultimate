#!/usr/bin/env python3
"""SHA-256 receipt chain for Maestro's autonomous runs (stdlib only).

  receipts.py log --action NAME [--in FILE_OR_TEXT ...] [--out FILE ...] [--note TEXT] [--meta k=v ...]
  receipts.py verify            -> "PASS n receipts, head <hash>" (exit 0) or "FAIL at line i: why" (exit 1)
  receipts.py tail [-n 5]

Each line of /work/receipts/chain.jsonl (or $FRAYMUS_RECEIPTS) holds ts, action, inputs/outputs with their sha256,
prev_hash (the previous receipt's hash, 64 zeros for the first) and hash = sha256 of the canonical JSON of the rest.
Editing, removing or reordering any line breaks verify.
"""
import argparse, fcntl, hashlib, json, os, sys, datetime

CHAIN = os.environ.get("FRAYMUS_RECEIPTS", "/work/receipts/chain.jsonl")
GENESIS = "0" * 64


def canon(d):
    return json.dumps(d, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def item(x):
    if os.path.isfile(x):
        return {"path": os.path.abspath(x), "bytes": os.path.getsize(x), "sha256": sha_file(x)}
    return {"text": x[:200], "sha256": hashlib.sha256(x.encode()).hexdigest()}


def _lines(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return [l for l in f.read().splitlines() if l.strip()]


def append(action, inputs=(), outputs=(), note="", meta=None, path=CHAIN):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a+", encoding="utf-8") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        lines = [l for l in f.read().splitlines() if l.strip()]
        prev = json.loads(lines[-1])["hash"] if lines else GENESIS
        r = {
            "seq": len(lines),
            "ts": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "action": action,
            "inputs": [item(i) for i in inputs],
            "outputs": [item(o) for o in outputs],
            "note": note,
            "meta": meta or {},
            "prev_hash": prev,
        }
        r["hash"] = hashlib.sha256(canon(r).encode()).hexdigest()
        f.write(canon(r) + "\n")
        f.flush()
        os.fsync(f.fileno())
    return r


def verify(path=CHAIN):
    prev = GENESIS
    lines = _lines(path)
    for i, l in enumerate(lines):
        try:
            r = json.loads(l)
        except ValueError:
            return False, f"FAIL at line {i}: not JSON"
        got = r.pop("hash", None)
        if r.get("prev_hash") != prev:
            return False, f"FAIL at line {i}: prev_hash does not match line {i-1}"
        if hashlib.sha256(canon(r).encode()).hexdigest() != got:
            return False, f"FAIL at line {i}: hash mismatch (edited)"
        prev = got
    return True, f"PASS {len(lines)} receipts, head {prev}"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--chain", default=CHAIN)
    sub = ap.add_subparsers(dest="cmd", required=True)
    lg = sub.add_parser("log")
    lg.add_argument("--action", required=True)
    lg.add_argument("--in", dest="inputs", action="append", default=[])
    lg.add_argument("--out", dest="outputs", action="append", default=[])
    lg.add_argument("--note", default="")
    lg.add_argument("--meta", action="append", default=[], help="k=v")
    sub.add_parser("verify")
    tl = sub.add_parser("tail")
    tl.add_argument("-n", type=int, default=5)
    a = ap.parse_args(argv)
    if a.cmd == "log":
        meta = dict(m.split("=", 1) for m in a.meta if "=" in m)
        r = append(a.action, a.inputs, a.outputs, a.note, meta, a.chain)
        print(json.dumps({"seq": r["seq"], "hash": r["hash"], "prev_hash": r["prev_hash"]}))
    elif a.cmd == "verify":
        ok, msg = verify(a.chain)
        print(msg)
        return 0 if ok else 1
    else:
        for l in _lines(a.chain)[-a.n:]:
            print(l)
    return 0


if __name__ == "__main__":
    sys.exit(main())
