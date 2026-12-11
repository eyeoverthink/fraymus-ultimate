#!/usr/bin/env python3
"""Inside the sandbox: everything in targets.json must be UNREACHABLE, and there must be no Docker socket."""
import json, os, socket, sys
t = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "targets.json")))
bad = 0
for name, host, port in t:
    try:
        s = socket.create_connection((host, port), timeout=3); s.close(); res = "REACHABLE"; bad += 1
    except Exception as e:
        res = "blocked (" + type(e).__name__ + ")"
    print(f"  {name:28} {host}:{port} -> {res}")
for p in ("/var/run/docker.sock", "/run/docker.sock"):
    ex = os.path.exists(p); bad += ex
    print(f"  docker socket {p:22} -> {'PRESENT' if ex else 'absent'}")
print("ISOLATION " + ("PASS" if not bad else f"FAIL ({bad})"))
sys.exit(1 if bad else 0)
