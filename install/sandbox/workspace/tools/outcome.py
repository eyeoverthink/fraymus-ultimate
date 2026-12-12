#!/usr/bin/env python3
"""Compact outcome contract for tool results (stdlib only, clean-room Fraymus code).

One line of key=value facts that a small local model (llama3.1:8b, llama3.2:3b) can parse reliably:

  status=done action=build_site out=/work/sites/x/index.html sha256=ab12...
  status=unverified action=deploy url=https://x.example verify_note=DO_NOT_CLAIM_DONE_UNTIL_VERIFIED
  status=failed action=pip_install error="no network" exit=1

Rules: status is done|unverified|failed. 'unverified' always carries verify_note=DO_NOT_CLAIM_DONE_UNTIL_VERIFIED
(the action ran but nothing proved it worked). 'failed' always carries error=. Values with spaces, quotes, '=' or
newlines are double-quoted with backslash escapes.

  outcome.py format --status done --action NAME [key=value ...]
  outcome.py parse "LINE"            -> JSON object (exit 2 if malformed)
  outcome.py assert "LINE"           -> exit 0 done, 3 unverified, 1 failed, 2 malformed

Python:  from outcome import format_outcome, parse_outcome, assert_verified
"""
import json, re, sys

STATUSES = ("done", "unverified", "failed")
VERIFY_NOTE = "DO_NOT_CLAIM_DONE_UNTIL_VERIFIED"
KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,47}$")
_PLAIN = re.compile(r"^[^\s\"=\\]+$")


class OutcomeError(ValueError):
    """Malformed outcome line or facts."""


class OutcomeNotVerified(RuntimeError):
    """Raised by assert_verified when status is not done."""

    def __init__(self, facts):
        self.facts = facts
        super().__init__(f"status={facts.get('status')} action={facts.get('action')}: not verified done")


def _value(v):
    if isinstance(v, bool):
        v = "true" if v else "false"
    elif v is None:
        v = "null"
    elif not isinstance(v, str):
        v = str(v)
    if v and _PLAIN.match(v):
        return v
    esc = v.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t")
    return '"' + esc + '"'


def format_outcome(status, action, **facts):
    """Build one outcome line. Raises OutcomeError on a bad status, action or key."""
    if status not in STATUSES:
        raise OutcomeError(f"status must be one of {STATUSES}, got {status!r}")
    if not action or not isinstance(action, str) or not re.match(r"^[A-Za-z0-9_.:/-]{1,80}$", action):
        raise OutcomeError(f"action must be a short identifier, got {action!r}")
    facts = dict(facts)
    for k in ("status", "action"):
        facts.pop(k, None)
    if status == "unverified":
        facts.pop("verify_note", None)
    if status == "failed" and not facts.get("error"):
        facts["error"] = "unspecified"
    parts = [f"status={status}", f"action={action}"]
    for k, v in facts.items():
        if not KEY_RE.match(k):
            raise OutcomeError(f"bad fact key {k!r} (lowercase snake_case)")
        parts.append(f"{k}={_value(v)}")
    if status == "unverified":
        parts.append(f"verify_note={VERIFY_NOTE}")
    return " ".join(parts)


def parse_outcome(line):
    """Parse an outcome line into an ordered dict of strings. Raises OutcomeError when malformed."""
    if not isinstance(line, str):
        raise OutcomeError("outcome must be a string")
    s = line.strip()
    out, i, n = {}, 0, len(s)
    while i < n:
        while i < n and s[i] in " \t":
            i += 1
        if i >= n:
            break
        j = s.find("=", i)
        if j < 0:
            raise OutcomeError(f"expected key=value at column {i}")
        key = s[i:j]
        if not KEY_RE.match(key):
            raise OutcomeError(f"bad key {key!r} at column {i}")
        i = j + 1
        if i < n and s[i] == '"':
            i += 1
            buf = []
            while True:
                if i >= n:
                    raise OutcomeError(f"unterminated quote for {key}")
                c = s[i]
                if c == "\\" and i + 1 < n:
                    buf.append({"n": "\n", "r": "\r", "t": "\t"}.get(s[i + 1], s[i + 1]))
                    i += 2
                    continue
                if c == '"':
                    i += 1
                    break
                buf.append(c)
                i += 1
            if i < n and s[i] not in " \t":
                raise OutcomeError(f"junk after quoted value of {key}")
            val = "".join(buf)
        else:
            j = i
            while j < n and s[j] not in " \t":
                j += 1
            val = s[i:j]
            if '"' in val:
                raise OutcomeError(f"stray quote in value of {key}")
            i = j
        if key in out:
            raise OutcomeError(f"duplicate key {key}")
        out[key] = val
    if out.get("status") not in STATUSES:
        raise OutcomeError(f"status must be one of {STATUSES}")
    if "action" not in out:
        raise OutcomeError("missing action")
    if out["status"] == "unverified" and out.get("verify_note") != VERIFY_NOTE:
        raise OutcomeError("unverified outcome must carry verify_note=" + VERIFY_NOTE)
    return out


def assert_verified(outcome):
    """Return the facts if status=done; raise OutcomeNotVerified otherwise (accepts a line or parsed dict)."""
    facts = parse_outcome(outcome) if isinstance(outcome, str) else dict(outcome)
    if facts.get("status") != "done":
        raise OutcomeNotVerified(facts)
    return facts


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    op, rest = argv[0], argv[1:]
    try:
        if op == "format":
            status = action = None
            facts = {}
            it = iter(rest)
            for a in it:
                if a == "--status":
                    status = next(it)
                elif a == "--action":
                    action = next(it)
                elif "=" in a:
                    k, v = a.split("=", 1)
                    facts[k] = v
                else:
                    raise OutcomeError(f"unexpected argument {a!r}")
            print(format_outcome(status, action, **facts))
            return 0
        if op == "parse":
            print(json.dumps(parse_outcome(" ".join(rest)), ensure_ascii=False))
            return 0
        if op == "assert":
            facts = parse_outcome(" ".join(rest))
            print(f"status={facts['status']} action={facts['action']}")
            return {"done": 0, "unverified": 3, "failed": 1}[facts["status"]]
    except (OutcomeError, StopIteration) as e:
        print(f"status=failed action=outcome.{op} error={_value(str(e) or 'missing value')}")
        return 2
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
