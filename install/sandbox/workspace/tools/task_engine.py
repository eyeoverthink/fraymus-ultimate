#!/usr/bin/env python3
"""Durable atomic task engine for long multi-round work (stdlib only, clean-room Fraymus code).

One JSON file per task in /work/tasks/<id>.json (or $FRAYMUS_TASKS). Every write goes to a temp file in the same
directory, is fsynced, then os.replace()d over the old file, so a crash leaves either the old or the new state, never
half a file. A per-task lock file serialises concurrent writers.

Budgets are enforced, not advisory: a checkpoint past max_rounds or past deadline_epoch is refused (exit 4) and the
task is marked blocked; resume refuses past max_restarts; a waiting_quota task refuses to resume before its wait ends.

  task_engine.py init ID --title T [--max-rounds 20] [--deadline-sec 3600 | --deadline-epoch E] [--max-restarts 3]
  task_engine.py checkpoint ID --note TEXT [--artifact PATH ...] [--state JSON]
  task_engine.py set-state ID queued|running|waiting_quota|blocked|done|failed [--note TEXT] [--wait-sec N]
  task_engine.py resume ID
  task_engine.py list [--status S]
  task_engine.py show ID

Status: queued -> running -> (waiting_quota | blocked) -> running ... -> done | failed (terminal).
Exit codes: 0 ok, 1 not found / refused transition, 2 usage error, 4 budget exhausted, 5 still waiting on quota.
Output: one outcome line (tools/outcome.py); show prints the task JSON.
"""
import contextlib, datetime, fcntl, hashlib, json, os, re, sys, tempfile, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from outcome import format_outcome  # noqa: E402

ROOT = os.environ.get("FRAYMUS_TASKS", "/work/tasks")
STATUSES = ("queued", "running", "waiting_quota", "blocked", "done", "failed")
TERMINAL = ("done", "failed")
ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
MAX_CHECKPOINTS = 500


class Refused(Exception):
    def __init__(self, msg, code=1):
        super().__init__(msg)
        self.code = code


def now():
    v = os.environ.get("TASK_ENGINE_NOW")  # deterministic clock for tests
    return int(float(v)) if v else int(time.time())


def iso(t):
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat(timespec="seconds")


def path_for(tid):
    if not ID_RE.match(tid or ""):
        raise Refused(f"bad task id {tid!r} (lowercase letters, digits, . _ -)", 2)
    return os.path.join(ROOT, tid + ".json")


@contextlib.contextmanager
def locked(tid):
    os.makedirs(ROOT, exist_ok=True)
    with open(os.path.join(ROOT, f".{tid}.lock"), "a+") as lf:
        fcntl.flock(lf, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lf, fcntl.LOCK_UN)


def atomic_write(path, obj):
    d = os.path.dirname(path)
    fd, tmp = tempfile.mkstemp(dir=d, prefix="." + os.path.basename(path) + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, indent=2, ensure_ascii=False)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
    with contextlib.suppress(OSError):
        dfd = os.open(d, os.O_RDONLY)
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)


def load(tid):
    p = path_for(tid)
    if not os.path.isfile(p):
        raise Refused(f"no task {tid}")
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def save(task):
    task["updated_at"] = iso(now())
    atomic_write(path_for(task["id"]), task)


def budget(task, t=None):
    t = now() if t is None else t
    return {"rounds_left": task["max_rounds"] - task["rounds_used"],
            "seconds_left": task["deadline_epoch"] - t,
            "restarts_left": task["max_restarts"] - task["restarts"]}


def _event(task, kind, note=""):
    task.setdefault("history", []).append({"ts": iso(now()), "event": kind, "status": task["status"], "note": note[:500]})
    task["history"] = task["history"][-200:]


def _block_if_exhausted(task):
    b = budget(task)
    why = "rounds" if b["rounds_left"] <= 0 else "deadline" if b["seconds_left"] <= 0 else None
    if why:
        if task["status"] not in TERMINAL:
            task["status"] = "blocked"
            task["last_error"] = f"budget:{why}"
            _event(task, "budget_exhausted", why)
            save(task)
        raise Refused(f"budget exhausted ({why}); rounds_used={task['rounds_used']}/{task['max_rounds']}", 4)


def _artifact(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return {"path": os.path.abspath(p), "sha256": h.hexdigest(), "bytes": os.path.getsize(p)}


def cmd_init(tid, title, max_rounds=20, deadline_sec=3600, deadline_epoch=None, max_restarts=3):
    if max_rounds < 1 or max_restarts < 0:
        raise Refused("max_rounds must be >= 1 and max_restarts >= 0", 2)
    with locked(tid):
        if os.path.exists(path_for(tid)):
            raise Refused(f"task {tid} already exists (show it, or resume it)")
        t = now()
        task = {"id": tid, "title": title or tid, "status": "queued", "created_at": iso(t), "updated_at": iso(t),
                "rounds_used": 0, "max_rounds": int(max_rounds),
                "deadline_epoch": int(deadline_epoch) if deadline_epoch is not None else t + int(deadline_sec),
                "restarts": 0, "max_restarts": int(max_restarts), "wait_until_epoch": None, "last_error": None,
                "checkpoints": [], "artifacts": [], "history": []}
        _event(task, "init", title or "")
        save(task)
    return task


def cmd_checkpoint(tid, note, artifacts=(), state=None):
    with locked(tid):
        task = load(tid)
        if task["status"] in TERMINAL:
            raise Refused(f"task is {task['status']}; it is finished")
        if task["status"] in ("waiting_quota", "blocked"):
            raise Refused(f"task is {task['status']}; resume it first")
        _block_if_exhausted(task)
        task["status"] = "running"
        task["rounds_used"] += 1
        arts = [_artifact(p) for p in artifacts]
        for a in arts:
            task["artifacts"] = [x for x in task["artifacts"] if x["path"] != a["path"]] + [a]
        task["checkpoints"].append({"round": task["rounds_used"], "ts": iso(now()), "note": note[:2000],
                                    "state": state, "artifacts": [a["path"] for a in arts]})
        task["checkpoints"] = task["checkpoints"][-MAX_CHECKPOINTS:]
        save(task)
    return task


ALLOWED = {
    "queued": {"running", "blocked", "failed"},
    "running": {"waiting_quota", "blocked", "done", "failed", "queued"},
    "waiting_quota": {"running", "blocked", "failed"},
    "blocked": {"running", "failed", "queued"},
}


def cmd_set_state(tid, status, note="", wait_sec=None):
    if status not in STATUSES:
        raise Refused(f"status must be one of {STATUSES}", 2)
    with locked(tid):
        task = load(tid)
        cur = task["status"]
        if cur in TERMINAL:
            raise Refused(f"task is {cur}; terminal states cannot change")
        if status != cur and status not in ALLOWED[cur]:
            raise Refused(f"{cur} -> {status} is not allowed (use resume to restart)")
        if status == "running":
            raise Refused("use resume to move a task back to running (it counts restarts and checks budgets)")
        task["status"] = status
        if status == "waiting_quota":
            task["wait_until_epoch"] = now() + int(wait_sec if wait_sec is not None else 300)
        if status in ("blocked", "failed") and note:
            task["last_error"] = note[:500]
        _event(task, "set_state", note)
        save(task)
    return task


def cmd_resume(tid):
    with locked(tid):
        task = load(tid)
        cur = task["status"]
        if cur in TERMINAL:
            raise Refused(f"task is {cur}; nothing to resume")
        if cur == "waiting_quota" and task.get("wait_until_epoch") and now() < task["wait_until_epoch"]:
            raise Refused(f"quota wait: {task['wait_until_epoch'] - now()} s left", 5)
        if cur != "queued":
            if task["restarts"] >= task["max_restarts"]:
                task["status"] = "blocked"
                task["last_error"] = "budget:restarts"
                _event(task, "budget_exhausted", "restarts")
                save(task)
                raise Refused(f"restart budget exhausted ({task['restarts']}/{task['max_restarts']})", 4)
        if cur == "blocked" and (task.get("last_error") or "").startswith("budget:") and \
                min(budget(task)["rounds_left"], budget(task)["seconds_left"]) <= 0:
            raise Refused(f"still over budget ({task['last_error']}); raise the budget with a new task", 4)
        _block_if_exhausted(task)
        if cur != "queued":
            task["restarts"] += 1
        task["status"] = "running"
        task["wait_until_epoch"] = None
        _event(task, "resume", f"from {cur}")
        save(task)
    return task


def cmd_list(status=None):
    if not os.path.isdir(ROOT):
        return []
    out = []
    for f in sorted(os.listdir(ROOT)):
        if f.endswith(".json") and not f.startswith("."):
            with contextlib.suppress(ValueError, OSError):
                t = json.load(open(os.path.join(ROOT, f), encoding="utf-8"))
                if status is None or t.get("status") == status:
                    out.append(t)
    return out


def _line(action, task, status="done", **extra):
    b = budget(task)
    last = task["checkpoints"][-1]["note"][:120] if task["checkpoints"] else ""
    return format_outcome(status, action, id=task["id"], task_status=task["status"],
                          rounds=f"{task['rounds_used']}/{task['max_rounds']}", seconds_left=b["seconds_left"],
                          restarts=f"{task['restarts']}/{task['max_restarts']}", last_checkpoint=last, **extra)


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__)
        return 0
    op, rest = argv[0], argv[1:]
    opts, multi, pos = {}, {"artifact": []}, []
    it = iter(rest)
    try:
        for a in it:
            if a.startswith("--"):
                k = a[2:]
                if k in multi:
                    multi[k].append(next(it))
                else:
                    opts[k] = next(it)
            else:
                pos.append(a)
        if op == "init":
            t = cmd_init(pos[0], opts.get("title", ""), int(opts.get("max-rounds", 20)), int(opts.get("deadline-sec", 3600)),
                         opts.get("deadline-epoch"), int(opts.get("max-restarts", 3)))
            print(_line("task.init", t))
        elif op == "checkpoint":
            st = json.loads(opts["state"]) if "state" in opts else None
            t = cmd_checkpoint(pos[0], opts.get("note", ""), multi["artifact"], st)
            print(_line("task.checkpoint", t, artifacts=len(t["artifacts"])))
        elif op == "set-state":
            t = cmd_set_state(pos[0], pos[1], opts.get("note", ""), opts.get("wait-sec"))
            print(_line("task.set_state", t))
        elif op == "resume":
            t = cmd_resume(pos[0])
            print(_line("task.resume", t))
        elif op == "list":
            ts = cmd_list(opts.get("status"))
            for t in ts:
                print(_line("task.list", t))
            if not ts:
                print(format_outcome("done", "task.list", count=0))
        elif op == "show":
            t = load(pos[0])
            print(json.dumps(dict(t, budget=budget(t)), indent=2, ensure_ascii=False))
        else:
            print(__doc__)
            return 2
        return 0
    except Refused as e:
        print(format_outcome("failed", "task." + op.replace("-", "_"), error=str(e), exit=e.code))
        return e.code
    except (IndexError, StopIteration, ValueError, OSError) as e:
        print(format_outcome("failed", "task." + op.replace("-", "_"), error=str(e) or "missing argument", exit=2))
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
