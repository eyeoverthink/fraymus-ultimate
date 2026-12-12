#!/usr/bin/env python3
"""Pure-data schedule rules with deterministic next-run and missed-run handling (stdlib only, clean-room Fraymus code).

A rule is plain JSON; nothing here reads the clock unless you pass it in, so results are reproducible.

  {"kind": "once",     "at": 1765500000}
  {"kind": "interval", "every_sec": 3600, "anchor": 0}
  {"kind": "daily",    "time": "09:30"}
  {"kind": "weekly",   "days": ["mon", "thu"], "time": "18:00"}
  {"kind": "monthly",  "day": 31, "time": "08:00", "clamp": true}   # clamp: short months fire on their last day
Optional on every rule: "tz" (IANA name, needs zoneinfo data) or "utc_offset_min" (fixed offset, default 0),
"start_epoch", "end_epoch".

next_after(rule, after_epoch)  -> first fire time strictly greater than after_epoch (or None)
evaluate_due(rule, last_run_epoch, now_epoch, max_lateness_sec)
  -> {"due": bool, "reason": "due"|"not_yet"|"stale_skipped"|"finished", "slot", "missed", "lateness_sec", "next"}
     Every slot in (last_run, now] is counted; only the newest one may run (missed counts the coalesced ones).
     If the newest slot is older than max_lateness_sec it is skipped, not run late ("stale_skipped"); record
     record_as_last_run as the new last run so the skip is not re-detected.

  schedule_rules.py check RULE           RULE = JSON text or a file path; exit 0 valid, 2 invalid
  schedule_rules.py next RULE [--after EPOCH] [--count N]
  schedule_rules.py due RULE --now EPOCH [--last EPOCH] [--max-lateness SEC]     exit 0 due, 1 not due, 2 invalid
"""
import calendar, datetime, json, os, re, sys

KINDS = ("once", "interval", "daily", "weekly", "monthly")
DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")
MAX_SLOTS = 100000


class RuleError(ValueError):
    pass


def _int(rule, k, lo=None):
    v = rule.get(k)
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != int(v):
        raise RuleError(f"{k} must be an integer")
    if lo is not None and v < lo:
        raise RuleError(f"{k} must be >= {lo}")
    return int(v)


def validate(rule):
    """Raise RuleError if the rule is not valid; return it normalised."""
    if not isinstance(rule, dict):
        raise RuleError("rule must be a JSON object")
    k = rule.get("kind")
    if k not in KINDS:
        raise RuleError(f"kind must be one of {KINDS}")
    allowed = {"kind", "tz", "utc_offset_min", "start_epoch", "end_epoch", "note"} | {
        "once": {"at"}, "interval": {"every_sec", "anchor"}, "daily": {"time"},
        "weekly": {"days", "time"}, "monthly": {"day", "time", "clamp"}}[k]
    extra = set(rule) - allowed
    if extra:
        raise RuleError(f"unknown field(s) for {k}: {sorted(extra)}")
    if k == "once":
        _int(rule, "at", 0)
    if k == "interval":
        _int(rule, "every_sec", 1)
        if "anchor" in rule:
            _int(rule, "anchor")
    if k in ("daily", "weekly", "monthly"):
        if not TIME_RE.match(str(rule.get("time", ""))):
            raise RuleError("time must be HH:MM (24h)")
    if k == "weekly":
        ds = rule.get("days")
        if not isinstance(ds, list) or not ds or any(d not in DAYS for d in ds):
            raise RuleError(f"days must be a non-empty list of {DAYS}")
    if k == "monthly":
        _int(rule, "day", 1)
        if rule["day"] > 31:
            raise RuleError("day must be 1..31")
        if "clamp" in rule and not isinstance(rule["clamp"], bool):
            raise RuleError("clamp must be true or false")
    if "utc_offset_min" in rule:
        if abs(_int(rule, "utc_offset_min")) > 18 * 60:
            raise RuleError("utc_offset_min out of range")
    for f in ("start_epoch", "end_epoch"):
        if f in rule and rule[f] is not None:
            _int(rule, f)
    if "tz" in rule:
        _tz(rule)
    return rule


def _tz(rule):
    if "tz" in rule:
        try:
            from zoneinfo import ZoneInfo
            return ZoneInfo(str(rule["tz"]))
        except Exception as e:  # missing tzdata or bad name
            raise RuleError(f"tz {rule['tz']!r} unavailable: {e}")
    return datetime.timezone(datetime.timedelta(minutes=int(rule.get("utc_offset_min", 0))))


def _epoch(tz, d, hh, mm):
    return int(datetime.datetime(d.year, d.month, d.day, hh, mm, tzinfo=tz).timestamp())


def _calendar_slots(rule, start_date, tz):
    """Yield fire epochs in ascending order from local date start_date onwards."""
    hh, mm = map(int, rule["time"].split(":"))
    k = rule["kind"]
    if k in ("daily", "weekly"):
        want = None if k == "daily" else {DAYS.index(x) for x in rule["days"]}
        d = start_date
        for _ in range(800):
            if want is None or d.weekday() in want:
                yield _epoch(tz, d, hh, mm)
            d += datetime.timedelta(days=1)
    else:
        y, m = start_date.year, start_date.month
        for _ in range(240):
            last = calendar.monthrange(y, m)[1]
            day = rule["day"]
            if day <= last or rule.get("clamp", True):
                yield _epoch(tz, datetime.date(y, m, min(day, last)), hh, mm)
            m += 1
            if m == 13:
                y, m = y + 1, 1


def next_after(rule, after_epoch):
    """Smallest fire time > after_epoch within [start_epoch, end_epoch], or None."""
    validate(rule)
    after = int(after_epoch)
    start, end = rule.get("start_epoch"), rule.get("end_epoch")
    if start is not None and after < start - 1:
        after = start - 1
    k = rule["kind"]
    t = None
    if k == "once":
        t = rule["at"] if rule["at"] > after else None
    elif k == "interval":
        every, anchor = rule["every_sec"], int(rule.get("anchor", 0))
        n = (after - anchor) // every + 1
        t = anchor + n * every
    else:
        tz = _tz(rule)
        d0 = datetime.datetime.fromtimestamp(after, tz).date() - datetime.timedelta(days=1)
        if k == "monthly":
            d0 = d0.replace(day=1)
        for c in _calendar_slots(rule, d0, tz):
            if c > after:
                t = c
                break
    if t is None or (end is not None and t > end):
        return None
    return t


def evaluate_due(rule, last_run_epoch, now_epoch, max_lateness_sec=None):
    validate(rule)
    now = int(now_epoch)
    if last_run_epoch is not None:
        base = int(last_run_epoch)
    elif rule.get("start_epoch") is not None:
        base = int(rule["start_epoch"]) - 1
    else:
        base = now - int(max_lateness_sec or 0) - 1
    slots, cur = 0, base
    latest = None
    while True:
        t = next_after(rule, cur)
        if t is None or t > now:
            break
        latest, cur = t, t
        slots += 1
        if slots >= MAX_SLOTS:
            break
    nxt = next_after(rule, now)
    if latest is None:
        return {"due": False, "reason": "not_yet" if nxt is not None else "finished", "slot": None, "missed": 0,
                "lateness_sec": None, "next": nxt}
    lateness = now - latest
    if max_lateness_sec is not None and lateness > int(max_lateness_sec):
        return {"due": False, "reason": "stale_skipped", "slot": latest, "missed": slots, "lateness_sec": lateness,
                "next": nxt, "record_as_last_run": now}
    return {"due": True, "reason": "due", "slot": latest, "missed": slots - 1, "lateness_sec": lateness, "next": nxt}


def _rule_arg(s):
    s = s.strip()
    if not s.startswith("{") and os.path.isfile(s):
        s = open(s, encoding="utf-8").read()
    try:
        return json.loads(s)
    except ValueError as e:
        raise RuleError(f"not JSON: {e}")


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    op, rest = argv[0], argv[1:]
    try:
        if not rest:
            raise RuleError("give a rule (JSON text or file)")
        rule = validate(_rule_arg(rest[0]))
        opts = {}
        it = iter(rest[1:])
        for a in it:
            if not a.startswith("--"):
                raise RuleError(f"unexpected argument {a!r}")
            opts[a[2:]] = int(next(it))
        if op == "check":
            print(f"OK kind={rule['kind']}")
            return 0
        if op == "next":
            t = opts.get("after")
            if t is None:
                import time
                t = int(time.time())
            out = []
            for _ in range(max(1, opts.get("count", 1))):
                t = next_after(rule, t)
                if t is None:
                    break
                out.append(t)
            print(json.dumps({"next": out}))
            return 0
        if op == "due":
            if "now" not in opts:
                raise RuleError("--now EPOCH is required (keeps results deterministic)")
            r = evaluate_due(rule, opts.get("last"), opts["now"], opts.get("max-lateness"))
            print(json.dumps(r))
            return 0 if r["due"] else 1
    except (RuleError, StopIteration, ValueError) as e:
        print(json.dumps({"error": str(e) or "missing value"}))
        return 2
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
