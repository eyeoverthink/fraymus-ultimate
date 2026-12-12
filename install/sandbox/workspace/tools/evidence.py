#!/usr/bin/env python3
"""Structured Evidence bundles with strict RFC 8785 (JCS) canonical SHA-256 digests (stdlib only, clean-room Fraymus code).

A bundle keeps four kinds of statement apart and never drops the residual unknowns:
  observations  what was directly read from the subject (file:line, byte offsets, manifest fields)
  derivations   what follows mechanically from observations (counts, hashes, parsed versions)
  inferences    judgement calls; say what they rest on
  unknowns      what could not be established. Required: list them, or create with --no-unknowns, which records
                "unknowns_declared_none": true so an empty list is an explicit claim, not an omission.

  evidence.py hash-file PATH                       -> sha256=<hex> bytes=<n>
  evidence.py canon [FILE|-]                       -> RFC 8785 canonical JSON of FILE (or stdin) on stdout
  evidence.py create --subject PATH --provider P --predicate-type T
                     [--obs TEXT ...] [--der TEXT ...] [--inf TEXT ...] [--unknown TEXT ... | --no-unknowns]
                     [--from-json SPEC.json] [--prev BUNDLE.json] [--created-at ISO] --out BUNDLE.json
  evidence.py verify BUNDLE.json [BUNDLE2.json ...] [--check-subject]
                     several bundles = one hash chain in order (chain_index 0,1,2.. and previous_hash links)

Exit codes: 0 ok, 1 verification failed, 2 usage/input error. Output is one compact outcome line (tools/outcome.py).
SPEC.json may hold any of observations/derivations/inferences/unknowns (lists of strings or objects).
"""
import datetime, decimal, hashlib, json, math, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from outcome import format_outcome  # noqa: E402

SCHEMA = "fraymus.evidence/v1"
SECTIONS = ("observations", "derivations", "inferences", "unknowns")
REQUIRED = ("schema", "subject", "provider", "predicate_type", "created_at", "chain_index", "previous_hash") + SECTIONS
MAX_SAFE = 2 ** 53


class JcsError(ValueError):
    pass


# ---------------------------------------------------------------- RFC 8785 JCS
def _es6_number(x):
    """ECMAScript Number::toString for a finite double (RFC 8785 section 3.2.2.3)."""
    if isinstance(x, int):
        if abs(x) <= MAX_SAFE:
            return str(x)
        x = float(x)  # same as JSON.parse in JavaScript: big integers become doubles
    if math.isnan(x) or math.isinf(x):
        raise JcsError("NaN and Infinity are not valid JSON numbers")
    if x == 0:
        return "0"  # also -0
    sign = "-" if x < 0 else ""
    # repr() is the shortest round-trip decimal; Decimal gives exact digits/exponent of that string
    _, digits, exp = decimal.Decimal(repr(abs(x))).as_tuple()
    ds = "".join(map(str, digits)).lstrip("0")  # leading zeros do not move the exponent
    stripped = ds.rstrip("0")
    exp += len(ds) - len(stripped)
    ds = stripped
    k = len(ds)
    n = exp + k  # value = 0.ds * 10^n
    if k <= n <= 21:
        s = ds + "0" * (n - k)
    elif 0 < n <= 21:
        s = ds[:n] + "." + ds[n:]
    elif -6 < n <= 0:
        s = "0." + "0" * (-n) + ds
    else:
        e = n - 1
        es = ("+" if e >= 0 else "-") + str(abs(e))
        s = ds + "e" + es if k == 1 else ds[0] + "." + ds[1:] + "e" + es
    return sign + s


_ESC = {'"': '\\"', "\\": "\\\\", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t"}


def _string(s):
    out = ['"']
    for ch in s:
        o = ord(ch)
        if ch in _ESC:
            out.append(_ESC[ch])
        elif o < 0x20:
            out.append("\\u%04x" % o)
        elif 0xD800 <= o <= 0xDFFF:
            raise JcsError("lone surrogate in string (not valid I-JSON)")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def _utf16_key(s):
    return s.encode("utf-16-be", "surrogatepass")


def canonicalize(value):
    """Return the RFC 8785 canonical form of a JSON value as str."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, (int, float)):
        return _es6_number(value)
    if isinstance(value, str):
        return _string(value)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(canonicalize(v) for v in value) + "]"
    if isinstance(value, dict):
        for k in value:
            if not isinstance(k, str):
                raise JcsError("object keys must be strings")
        items = sorted(value.items(), key=lambda kv: _utf16_key(kv[0]))
        return "{" + ",".join(_string(k) + ":" + canonicalize(v) for k, v in items) + "}"
    raise JcsError(f"not a JSON value: {type(value).__name__}")


def canonical_bytes(value):
    return canonicalize(value).encode("utf-8")


def jcs_sha256(value):
    return hashlib.sha256(canonical_bytes(value)).hexdigest()


def sha256_file(path):
    h = hashlib.sha256()
    n = 0
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
            n += len(b)
    return h.hexdigest(), n


# ---------------------------------------------------------------- bundles
def _items(xs, section):
    out = []
    for x in xs or []:
        if isinstance(x, str):
            x = x.strip()
            if not x:
                continue
        elif not isinstance(x, dict):
            raise ValueError(f"{section}: items must be strings or objects")
        out.append(x)
    return out


def build_bundle(subject_path, provider, predicate_type, observations=(), derivations=(), inferences=(),
                 unknowns=(), no_unknowns=False, previous=None, created_at=None):
    """Build and digest a bundle. previous = the prior bundle dict in the chain (or None)."""
    if not provider or not predicate_type:
        raise ValueError("provider and predicate_type are required")
    unk = _items(unknowns, "unknowns")
    if not unk and not no_unknowns:
        raise ValueError("list residual unknowns (--unknown) or state there are none (--no-unknowns)")
    if unk and no_unknowns:
        raise ValueError("--no-unknowns contradicts the unknowns given")
    sha, size = sha256_file(subject_path)
    b = {
        "schema": SCHEMA,
        "subject": {"path": os.path.abspath(subject_path), "sha256": sha, "bytes": size},
        "provider": provider,
        "predicate_type": predicate_type,
        "created_at": created_at or datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "observations": _items(observations, "observations"),
        "derivations": _items(derivations, "derivations"),
        "inferences": _items(inferences, "inferences"),
        "unknowns": unk,
        "chain_index": 0 if previous is None else int(previous["chain_index"]) + 1,
        "previous_hash": None if previous is None else previous["digest"]["value"],
    }
    if no_unknowns:
        b["unknowns_declared_none"] = True
    b["digest"] = {"alg": "sha256", "canon": "RFC8785-JCS", "value": jcs_sha256(b)}
    return b


def verify_bundle(b, check_subject=False):
    """Return a list of problems (empty = valid)."""
    if not isinstance(b, dict):
        return ["bundle is not a JSON object"]
    errs = [f"missing field {k}" for k in REQUIRED if k not in b]
    if errs:
        return errs
    if b["schema"] != SCHEMA:
        errs.append(f"unknown schema {b['schema']!r}")
    for s in SECTIONS:
        if not isinstance(b[s], list):
            errs.append(f"{s} must be a list")
    if isinstance(b["unknowns"], list) and not b["unknowns"] and b.get("unknowns_declared_none") is not True:
        errs.append("unknowns is empty without unknowns_declared_none: true (silent omission)")
    subj = b.get("subject") or {}
    if not isinstance(subj.get("sha256"), str) or len(subj["sha256"]) != 64:
        errs.append("subject.sha256 missing or malformed")
    d = b.get("digest") or {}
    if d.get("alg") != "sha256" or d.get("canon") != "RFC8785-JCS":
        errs.append("digest must be sha256 over RFC8785-JCS")
    body = {k: v for k, v in b.items() if k != "digest"}
    try:
        if jcs_sha256(body) != d.get("value"):
            errs.append("digest mismatch (bundle was edited)")
    except JcsError as e:
        errs.append(f"not canonicalizable: {e}")
    if check_subject and not errs:
        p = subj.get("path", "")
        if not os.path.isfile(p):
            errs.append(f"subject file not found: {p}")
        elif sha256_file(p)[0] != subj["sha256"]:
            errs.append("subject file changed since the bundle was made")
    return errs


def verify_chain(bundles, check_subject=False):
    for i, b in enumerate(bundles):
        errs = verify_bundle(b, check_subject)
        if errs:
            return False, f"bundle {i}: " + "; ".join(errs)
        want_prev = None if i == 0 else bundles[i - 1]["digest"]["value"]
        if len(bundles) > 1 or b["chain_index"] == 0:
            if b["chain_index"] != (bundles[0]["chain_index"] + i):
                return False, f"bundle {i}: chain_index {b['chain_index']} out of order"
            if i > 0 and b["previous_hash"] != want_prev:
                return False, f"bundle {i}: previous_hash does not match bundle {i-1}"
            if i == 0 and b["chain_index"] == 0 and b["previous_hash"] is not None:
                return False, "bundle 0: genesis bundle must have previous_hash null"
    return True, bundles[-1]["digest"]["value"]


def _load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _write_atomic(path, data):
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    tmp = os.path.join(d, f".{os.path.basename(path)}.{os.getpid()}.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    op, rest = argv[0], argv[1:]
    try:
        if op == "hash-file":
            sha, n = sha256_file(rest[0])
            print(format_outcome("done", "evidence.hash_file", path=rest[0], sha256=sha, bytes=n))
            return 0
        if op == "canon":
            src = rest[0] if rest else "-"
            data = json.loads(sys.stdin.read() if src == "-" else open(src, encoding="utf-8").read())
            sys.stdout.write(canonicalize(data))
            return 0
        if op == "create":
            o = {"obs": [], "der": [], "inf": [], "unknown": []}
            opts = {}
            flags = set()
            it = iter(rest)
            for a in it:
                key = a[2:] if a.startswith("--") else None
                if key in o:
                    o[key].append(next(it))
                elif key in ("subject", "provider", "predicate-type", "from-json", "prev", "out", "created-at"):
                    opts[key] = next(it)
                elif key == "no-unknowns":
                    flags.add(key)
                else:
                    raise ValueError(f"unexpected argument {a!r}")
            for req in ("subject", "provider", "predicate-type", "out"):
                if req not in opts:
                    raise ValueError(f"--{req} is required")
            if "from-json" in opts:
                spec = _load(opts["from-json"])
                o["obs"] += spec.get("observations", [])
                o["der"] += spec.get("derivations", [])
                o["inf"] += spec.get("inferences", [])
                o["unknown"] += spec.get("unknowns", [])
            prev = _load(opts["prev"]) if "prev" in opts else None
            if prev is not None:
                perr = verify_bundle(prev)
                if perr:
                    print(format_outcome("failed", "evidence.create", error="previous bundle invalid: " + "; ".join(perr)))
                    return 1
            b = build_bundle(opts["subject"], opts["provider"], opts["predicate-type"], o["obs"], o["der"], o["inf"],
                             o["unknown"], "no-unknowns" in flags, prev, opts.get("created-at"))
            _write_atomic(opts["out"], json.dumps(b, indent=2, ensure_ascii=False) + "\n")
            print(format_outcome("done", "evidence.create", out=opts["out"], digest=b["digest"]["value"],
                                 chain_index=b["chain_index"], unknowns=len(b["unknowns"]),
                                 subject_sha256=b["subject"]["sha256"]))
            return 0
        if op == "verify":
            check = "--check-subject" in rest
            paths = [p for p in rest if p != "--check-subject"]
            if not paths:
                raise ValueError("give at least one bundle")
            ok, msg = verify_chain([_load(p) for p in paths], check)
            if ok:
                print(format_outcome("done", "evidence.verify", bundles=len(paths), head=msg))
                return 0
            print(format_outcome("failed", "evidence.verify", bundles=len(paths), error=msg))
            return 1
    except (ValueError, OSError, StopIteration, IndexError) as e:
        print(format_outcome("failed", "evidence." + op.replace("-", "_"), error=str(e) or "missing argument"))
        return 2
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
