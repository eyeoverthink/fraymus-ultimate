#!/usr/bin/env python3
"""Tiny job scheduler for Maestro (stdlib only). Jobs live in /work/schedules/jobs.json; every run is receipted.

  scheduler.py add NAME --cmd "shell command" (--every SECONDS | --cron "*/15 * * * *") [--timeout 600]
  scheduler.py list | remove NAME | enable NAME | disable NAME
  scheduler.py run NAME        run now, whether due or not
  scheduler.py tick            run every job that is due, once (the host timer calls this every minute)
  scheduler.py worker [--interval 30]   loop forever calling tick (only for a long-lived container)

Cron: 5 fields (minute hour day-of-month month day-of-week), each *, N, a-b, a,b,c, or */n / a-b/n, in UTC.
Run output goes to /work/schedules/logs/NAME.log.
"""
import argparse, datetime as dt, fcntl, json, os, subprocess, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import receipts  # noqa: E402

ROOT = os.environ.get("FRAYMUS_SCHEDULES", "/work/schedules")
JOBS = os.path.join(ROOT, "jobs.json")
LOGS = os.path.join(ROOT, "logs")


def _field(spec, lo, hi):
    out = set()
    for part in spec.split(","):
        step = 1
        if "/" in part:
            part, s = part.split("/", 1)
            step = int(s)
        if part in ("*", ""):
            a, b = lo, hi
        elif "-" in part:
            a, b = map(int, part.split("-", 1))
        else:
            a = b = int(part)
        out.update(range(a, b + 1, step))
    return out


def cron_match(expr, t):
    f = expr.split()
    if len(f) != 5:
        raise ValueError("cron needs 5 fields")
    m, h, dom, mon, dow = (_field(f[0], 0, 59), _field(f[1], 0, 23), _field(f[2], 1, 31),
                           _field(f[3], 1, 12), _field(f[4], 0, 7))
    wd = (t.weekday() + 1) % 7  # cron: 0 = Sunday
    return t.minute in m and t.hour in h and t.day in dom and t.month in mon and (wd in dow or (wd == 0 and 7 in dow))


def load():
    if not os.path.exists(JOBS):
        return {}
    with open(JOBS) as f:
        return json.load(f)


def save(jobs):
    os.makedirs(ROOT, exist_ok=True)
    tmp = JOBS + ".tmp"
    with open(tmp, "w") as f:
        json.dump(jobs, f, indent=2, sort_keys=True)
    os.replace(tmp, JOBS)


def due(job, now):
    if not job.get("enabled", True):
        return False
    last = job.get("last_run")
    if job.get("every"):
        return last is None or now.timestamp() - last >= job["every"]
    if job.get("cron"):
        minute = now.replace(second=0, microsecond=0)
        return cron_match(job["cron"], minute) and (last is None or last < minute.timestamp())
    return False


def run_job(name, job):
    os.makedirs(LOGS, exist_ok=True)
    log = os.path.join(LOGS, f"{name}.log")
    started = time.time()
    try:
        p = subprocess.run(job["cmd"], shell=True, capture_output=True, text=True, timeout=job.get("timeout", 600))
        code, out, err = p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired as e:
        code, out, err = None, e.stdout or "", f"timed out after {job.get('timeout', 600)} s"
    with open(log, "a") as f:
        f.write(f"=== {dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')} exit={code}\n{out}{err}\n")
    r = receipts.append("schedule:" + name, inputs=[job["cmd"]], outputs=[log],
                        note=f"exit={code}", meta={"duration_s": round(time.time() - started, 2), "exit": code})
    return code, r["hash"]


def tick():
    os.makedirs(ROOT, exist_ok=True)
    with open(os.path.join(ROOT, ".lock"), "w") as lk:
        fcntl.flock(lk, fcntl.LOCK_EX)
        jobs, now, ran = load(), dt.datetime.now(dt.timezone.utc), []
        for name, job in sorted(jobs.items()):
            if due(job, now):
                code, h = run_job(name, job)
                job["last_run"], job["last_exit"], job["last_receipt"] = now.timestamp(), code, h
                ran.append((name, code, h))
        save(jobs)
    return ran


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="op", required=True)
    a_ = sub.add_parser("add"); a_.add_argument("name"); a_.add_argument("--cmd", required=True)
    g = a_.add_mutually_exclusive_group(required=True)
    g.add_argument("--every", type=int); g.add_argument("--cron")
    a_.add_argument("--timeout", type=int, default=600)
    for c in ("remove", "enable", "disable", "run"):
        sub.add_parser(c).add_argument("name")
    sub.add_parser("list"); sub.add_parser("tick")
    w = sub.add_parser("worker"); w.add_argument("--interval", type=int, default=30)
    a = ap.parse_args(argv)
    jobs = load()
    if a.op == "add":
        if a.cron:
            cron_match(a.cron, dt.datetime.now(dt.timezone.utc))  # validate
        jobs[a.name] = {"cmd": a.cmd, "every": a.every, "cron": a.cron, "timeout": a.timeout,
                        "enabled": True, "last_run": None}
        save(jobs); print(f"added {a.name}")
    elif a.op == "list":
        print(json.dumps(jobs, indent=2, sort_keys=True))
    elif a.op in ("remove", "enable", "disable"):
        if a.name not in jobs:
            print(f"no job {a.name}"); return 1
        if a.op == "remove":
            del jobs[a.name]
        else:
            jobs[a.name]["enabled"] = a.op == "enable"
        save(jobs); print(f"{a.op}d {a.name}")
    elif a.op == "run":
        if a.name not in jobs:
            print(f"no job {a.name}"); return 1
        code, h = run_job(a.name, jobs[a.name])
        jobs[a.name].update(last_run=time.time(), last_exit=code, last_receipt=h); save(jobs)
        print(json.dumps({"job": a.name, "exit": code, "receipt": h})); return 0 if code == 0 else 1
    elif a.op == "tick":
        for name, code, h in tick():
            print(json.dumps({"job": name, "exit": code, "receipt": h}))
    elif a.op == "worker":
        while True:
            tick(); time.sleep(a.interval)
    return 0


if __name__ == "__main__":
    sys.exit(main())
