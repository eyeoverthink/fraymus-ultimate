"""Durable local coordinator. SQLite transactions contain no network or model calls."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
import os
import threading
import time
import uuid

from spine import inference, routing, tools
from spine.export import export
from spine.inference import dump, digest
from spine.synapse import Bus
from json import loads


SCHEMA = """
CREATE TABLE IF NOT EXISTS projects(
 id TEXT PRIMARY KEY,owner TEXT,title TEXT,budget INTEGER,spent INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS jobs(
 id TEXT PRIMARY KEY,project TEXT,request TEXT,signature TEXT,body TEXT,UNIQUE(project,request));
CREATE TABLE IF NOT EXISTS records(
 id TEXT PRIMARY KEY,project TEXT,kind TEXT,body TEXT);
CREATE INDEX IF NOT EXISTS project_records ON records(project,kind);
CREATE TRIGGER IF NOT EXISTS freeze_record BEFORE UPDATE ON records BEGIN
 SELECT RAISE(ABORT, 'immutable manifest'); END;
CREATE TRIGGER IF NOT EXISTS keep_record BEFORE DELETE ON records BEGIN
 SELECT RAISE(ABORT, 'immutable manifest'); END;
"""
TERMINAL = {"done", "failed", "denied", "expired", "cancelled", "review"}
MAX_CALLS = 24
APPROVAL_TTL = 600


def uid():
    return str(uuid.uuid4())


def records(db, project, kind, count=50):
    rows = db.execute("SELECT id,body FROM records WHERE project=? AND kind=? ORDER BY rowid DESC LIMIT ?",
                      (project, kind, count))
    return [dict(loads(r["body"]), id=r["id"]) for r in rows]


def record(db, project, kind, value):
    key = digest([project, kind, value])
    db.execute("INSERT OR IGNORE INTO records VALUES(?,?,?,?)", (key, project, kind, dump(value)))
    return key


def project_for(db, owner, project):
    row = db.execute("SELECT id,title,budget,spent FROM projects WHERE owner=? AND id=?", (owner, project)).fetchone()
    if not row:
        raise ValueError("Project not found in this operator session")
    return dict(row)


def fetch(db, project, job_id):
    row = db.execute("SELECT body FROM jobs WHERE project=? AND id=?", (project, job_id)).fetchone()
    if not row:
        raise ValueError("Job not found")
    return loads(row[0])


def save(bus, job, event):
    bus.db.execute("UPDATE jobs SET body=? WHERE id=?", (dump(job), job["id"]))
    bus.log(event, job=job["id"], project=job["project"], status=job["status"], sha256=digest(job))


def stop(bus, job, status, message):
    job.update(status=status, reply=message)
    if job["steps"] and job["steps"][-1]["status"] in {"approval", "ready", "running"}:
        job["steps"][-1]["status"] = status
    save(bus, job, status)


def charge(db, project):
    if not db.execute("UPDATE projects SET spent=spent+1 WHERE id=? AND spent<budget", (project,)).rowcount:
        raise ValueError("Project action budget reached")


def render_context(db, project, board):
    """Freeze dependencies before approval, including branches off older edits."""
    parent = board.get("parent")
    if parent is not None:
        row = db.execute("SELECT body FROM records WHERE project=? AND kind='version' AND id=?",
                         (project, tools.bounded(parent, 64))).fetchone()
        if not row:
            raise ValueError("Unknown storyboard version for this project")
        original = loads(row[0])
        return dict(parent=parent, sources=original["sources"], scripts=original["scripts"])
    previous = records(db, project, "version", 1)
    return dict(parent=previous[0]["id"] if previous and "parent" not in board else None,
                sources=[r["id"] for r in records(db, project, "source")],
                scripts=[r["id"] for r in records(db, project, "script", 1)])


class Runtime:
    def __init__(self, data, repo=None):
        self.data = Path(data).resolve()
        self.data.mkdir(parents=True, exist_ok=True)
        self.path = self.data / "spine.db"
        self.repo = Path(repo).resolve() if repo else None
        self.pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="duet")
        self.locks = {}
        self.guard = threading.Lock()
        self.active = {}
        self.encoding = threading.Lock()
        self.bus = Bus(self.path)
        self.bus.db.executescript(SCHEMA)
        self.bus.verify_audit()
        self.bus.close()
        self.recover()

    @contextmanager
    def tx(self):
        bus = Bus(self.path)
        try:
            with bus.tx():
                yield bus
        finally:
            bus.close()

    def recover(self):
        restart = []
        with self.tx() as bus:
            for row in bus.db.execute("SELECT body FROM jobs WHERE json_extract(body,'$.status') IN ('running','queued','approval')").fetchall():
                job = loads(row[0])
                last = job["steps"][-1] if job["steps"] else {}
                if job["status"] == "approval":
                    if last["expires"] < time.time():
                        stop(bus, job, "expired", "Approval expired.")
                    continue
                if last.get("status") == "running" and last["tool"] != "render_video":
                    stop(bus, job, "review", "Interrupted action. Check its outcome before retrying; no replay.")
                    continue
                if last.get("status") == "ready" and last.get("approved"):
                    stop(bus, job, "review", "Restart before dispatch. Re-submit to authorize a fresh operation.")
                    continue
                job["status"] = "queued"
                save(bus, job, "recovered")
                restart.append((job["project"], job["id"]))
        for pair in restart:
            self.schedule(*pair)

    def create(self, owner, title, budget=200):
        title = tools.bounded(title, 120)
        if type(budget) is not int or not 1 <= budget <= 10000:
            raise ValueError("Budget must be 1 to 10000 local actions")
        key = uid()
        (self.data / key / "assets").mkdir(parents=True)
        with self.tx() as bus:
            bus.db.execute("INSERT INTO projects(id,owner,title,budget) VALUES(?,?,?,?)", (key, owner, title, budget))
            bus.log("project", project=key, owner=owner, budget=budget)
        return key

    def state(self, owner, project=None):
        with self.tx() as bus:
            db = bus.db
            projects = [dict(row) for row in db.execute("SELECT id,title FROM projects WHERE owner=? ORDER BY rowid DESC", (owner,))]
        if not projects:
            self.create(owner, "Solar greenhouse")
            return self.state(owner)
        project = project or projects[0]["id"]
        with self.tx() as bus:
            current = project_for(bus.db, owner, project)
            jobs = [loads(row[0]) for row in bus.db.execute(
                "SELECT body FROM jobs WHERE project=? ORDER BY rowid DESC LIMIT 100", (project,))]
            for job in jobs:
                if job["status"] == "approval" and job["steps"][-1]["expires"] <= time.time():
                    stop(bus, job, "expired", "Approval expired.")
            versions = records(bus.db, project, "version")
            sources = records(bus.db, project, "source")
            scripts = records(bus.db, project, "script")
        return dict(projects=projects, project=current, jobs=jobs, versions=versions,
                    sources=sources, scripts=scripts, assets=self.assets(project),
                    models=list(inference.models()), model=inference.preferred(), tools=tools.catalog(),
                    skills=list(routing.SKILLS))

    def assets(self, project):
        return sorted(f.name for f in (self.data / project / "assets").iterdir()
                      if f.is_file() and f.suffix.lower() in {".jpg", ".png", ".mp4", ".wav"})

    def submit(self, owner, data):
        project = data["project"]
        profile, mode = data.get("profile", "duet"), data.get("mode", "supervised")
        tools.eligible(profile, mode)
        direct = data.get("tool") or ""
        text = tools.bounded(data.get("text") or direct, 8000)
        model = data.get("model") or ""
        args = data.get("args", {})
        if not isinstance(direct, str) or not isinstance(args, dict) or not isinstance(model, str):
            raise ValueError("Invalid job parameters")
        spec = dict(text=text, profile=profile, mode=mode, model=model, tool=direct, args=args)
        if len(dump(spec)) > 64000:
            raise ValueError("Job too large")
        request = tools.bounded(data.get("key", uid()), 128)
        signature = digest(spec)
        # Key retries by the operator's request, not a changing Auto selection.
        needs_model = not direct or direct == "consult"
        selected = (model or routing.choose(profile, self.data / "ranking.json")) if needs_model else ""
        installed = inference.models() if needs_model else {}
        job = dict(**spec, id=uid(), project=project, created=int(time.time()*1000),
                   status="queued", steps=[], reply="", modelDigest=installed.get(selected))
        job["model"] = selected
        with self.tx() as bus:
            db = bus.db
            project_for(db, owner, project)
            prior = db.execute("SELECT id,signature FROM jobs WHERE project=? AND request=?", (project, request)).fetchone()
            if prior:
                if signature != prior["signature"]:
                    raise ValueError("Idempotency key already used with different input")
                return prior["id"]
            if needs_model and selected not in installed:
                raise ValueError("Choose a local model for chat; direct tools can run without one.")
            db.execute("INSERT INTO jobs VALUES(?,?,?,?,?)", (job["id"], project, request, signature, dump(job)))
            save(bus, job, "submitted")
        self.schedule(project, job["id"])
        return job["id"]

    def decide(self, owner, project, job_id, step, approve):
        if type(approve) is not bool:
            raise ValueError("Expected an explicit decision")
        with self.tx() as bus:
            project_for(bus.db, owner, project)
            job = fetch(bus.db, project, job_id)
            if job["status"] != "approval" or job["steps"][-1]["id"] != step:
                raise ValueError("No matching pending approval")
            action = job["steps"][-1]
            if time.time() >= action["expires"]:
                stop(bus, job, "expired", "Approval expired.")
                return
            action.update(approved=approve, operator=owner, decided=time.time())
            if not approve:
                stop(bus, job, "denied", "Operator denied the action. Nothing further dispatched.")
                return
            job["status"] = "queued"
            action["status"] = "ready"
            save(bus, job, "approved")
        self.schedule(project, job_id)

    def cancel(self, owner, project, job_id):
        with self.tx() as bus:
            project_for(bus.db, owner, project)
            job = fetch(bus.db, project, job_id)
            if job["status"] not in TERMINAL:
                stop(bus, job, "cancelled", "Stopped dispatch. An already accepted external action may finish.")
        with self.guard:
            if job_id in self.active:
                self.active[job_id].set()

    def schedule(self, project, job_id):
        self.pool.submit(self.worker, project, job_id)

    def worker(self, project, job_id):
        with self.guard:
            lock = self.locks.setdefault(job_id, threading.Lock())
        with lock:
            event = threading.Event()
            with self.guard:
                self.active[job_id] = event
            try:
                while not event.is_set() and self.tick(project, job_id, event.is_set):
                    pass
            except Exception as exc:
                with self.tx() as bus:
                    job = fetch(bus.db, project, job_id)
                    if job["status"] not in TERMINAL:
                        stop(bus, job, "failed", str(exc)[:1000] or type(exc).__name__)
            finally:
                with self.guard:
                    self.active.pop(job_id, None)

    def plan(self, job):
        if job["modelDigest"] and inference.models().get(job["model"]) != job["modelDigest"]:
            raise ValueError("Local model changed or unavailable. Review and resubmit with an installed model.")
        if job["tool"]:
            return {"tool": job["tool"], "args": job["args"]}
        project = job["project"]
        with self.tx() as bus:
            charge(bus.db, project)
            recent = bus.db.execute("SELECT body FROM jobs WHERE project=? AND id!=? AND json_extract(body,'$.status')='done' ORDER BY rowid DESC LIMIT 3",
                                    (project, job["id"])).fetchall()
            memory = [{"user": j["text"][:400], "result": j["reply"][:500]} for j in map(lambda r: loads(r[0]), recent)]
        history = [dict(tool=s["tool"], status=s["status"], record=s.get("record"), result=dump(s.get("result"))[:1800])
                   for s in job["steps"][-5:]]
        catalog = tools.eligible(job["profile"], job["mode"])
        for attempt in range(2):
            try:
                decision = inference.action(job["model"], routing.enrich(job["text"]), catalog, history, memory)
                if not isinstance(decision, dict) or not isinstance(decision.get("tool"), str):
                    raise ValueError("Malformed model output")
                if decision["tool"] != "finish" and decision["tool"] not in catalog:
                    raise ValueError("Unknown tool")
                if not isinstance(decision.get("args", {}), dict) or len(dump(decision)) > 64000:
                    raise ValueError("Malformed tool arguments")
                return decision
            except ValueError as exc:
                if attempt:
                    raise
                with self.tx() as bus:
                    charge(bus.db, project)
                history.append({"error": str(exc)[:300], "correction": "Return valid JSON using the catalog."})

    def tick(self, project, job_id, cancelled):
        with self.tx() as bus:
            job = fetch(bus.db, project, job_id)
            if job["status"] not in {"queued", "running"}:
                return False
            job["status"] = "running"
            last = job["steps"][-1] if job["steps"] else None
            pending = last and last["status"] in ("ready", "running")
            if not pending and len(job["steps"]) >= MAX_CALLS:
                stop(bus, job, "failed", "Action limit reached. Review receipts before continuing.")
                return False
            save(bus, job, "dispatch")
        decision = None if pending else self.plan(job)
        with self.tx() as bus:
            job = fetch(bus.db, project, job_id)
            if job["status"] != "running" or cancelled():
                return False
            if decision:
                name = decision["tool"]
                if name == "finish" and not job["tool"]:
                    stop(bus, job, "done", tools.bounded(decision.get("reply"), 16000))
                    return False
                args = decision.get("args", {})
                repeated = [s for s in job["steps"] if s["tool"] == name and s["args"] == args]
                if repeated and (name not in tools.READ or len(repeated) > 1):
                    stop(bus, job, "review", "Repeated action blocked. Inspect the previous result.")
                    return False
                action = dict(id=uid(), tool=name, args=args, status="ready", agency=tools.agency(name, args))
                job["steps"].append(action)
            else:
                action = job["steps"][-1]
                name, args = action["tool"], action["args"]
            rule = tools.policy(job["profile"], job["mode"], name)
            if rule == "deny":
                stop(bus, job, "denied", "Not permitted by this profile or mode.")
                return False
            if name == "render_video" and "context" not in action:
                action["context"] = render_context(bus.db, project, args)
            if rule == "ask" and action["status"] != "running":
                if not action.get("approved"):
                    action.update(status="approval", expires=time.time()+APPROVAL_TTL)
                    job.update(status="approval")
                    save(bus, job, "approval_requested")
                    return False
                if action["expires"] <= time.time():
                    stop(bus, job, "expired", "Approval expired before dispatch.")
                    return False
            if action["status"] != "running":
                charge(bus.db, project)
                action.update(status="running", started=time.time())
                bus.put_state(action["agency"], action["id"], {"tool": name, "sha256": digest(args)}, 0)
                save(bus, job, "claimed")
        try:
            result = self.invoke(project, job, action, cancelled)
            if len(dump(result)) > 600000:
                raise ValueError("Tool result exceeds the receipt size limit")
            failed = ((name == "test" and not result.get("ok"))
                      or (name == "landing_page" and not result.get("tests", {}).get("ok"))
                      or (name == "run_process" and result.get("exit") != 0))
            if failed:
                result["error"] = f"{name} checks failed. See the Code receipt."
        except Exception as exc:
            result = {"error": str(exc)[:1200] or type(exc).__name__}
            failed = True
        with self.tx() as bus:
            job = fetch(bus.db, project, job_id)
            action = job["steps"][-1]
            action.update(result=result, finished=time.time(), sha256=digest(result))
            bus.put_state(action["agency"], action["id"], {"failed": failed, "sha256": digest(result)}, 1)
            if job["status"] == "cancelled":
                save(bus, job, "late_result")
                return False
            action["status"] = "failed" if failed else "done"
            if not failed:
                self.archive(bus.db, job, action)
            if failed and (job["tool"] or name in tools.ALWAYS_ASK):
                stop(bus, job, "failed", result["error"])
                return False
            if job["tool"]:
                stop(bus, job, "done", "Verified local MP4 ready." if name == "render_video" else
                     f"{name} returned a result. Review the receipt.")
                return False
            save(bus, job, "checkpoint")
        return True

    def invoke(self, project, job, action, cancelled):
        name, args = action["tool"], action["args"]
        root = self.data / project
        if name == "consult" and inference.models().get(job["model"]) != job["modelDigest"]:
            raise ValueError("Local model changed since approval was requested.")
        if name == "render_video":
            with self.encoding:
                if cancelled():
                    raise ValueError("Cancelled")
                return export(root, action["id"], args, cancelled)
        if name in {"project_info", "read_sources", "save_script"}:
            with self.tx() as bus:
                sources = records(bus.db, project, "source")
                scripts = records(bus.db, project, "script", 1)
                if name == "project_info":
                    versions = records(bus.db, project, "version", 1)
                    return {"assets": self.assets(project), "board": dict(versions[0]["board"], parent=versions[0]["id"]) if versions else None,
                            "sources": [s["id"] for s in sources]}
                if name == "read_sources":
                    return dict(sources=sources[:10], scripts=scripts)
                lines = args["lines"]
                if not isinstance(lines, list) or not 1 <= len(lines) <= 100:
                    raise ValueError("Supply 1–100 sourced lines")
                for line in lines:
                    tools.bounded(line["text"], 1600)
                    ids = line["sources"]
                    if not isinstance(ids, list) or not ids or not set(ids) <= {s["id"] for s in sources}:
                        raise ValueError("Every line must reference an archived source")
                return dict(lines=lines)
        scope = ("task:" + str(args.get("task", "main")).lower() if name in {
            "checkout", "write_file", "read_file", "edit_file", "test", "diff", "list_files", "run_process", "landing_page"
        } else "registry")
        with self.guard:
            lock = self.locks.setdefault((project, scope), threading.Lock())
        with lock:
            if cancelled():
                raise ValueError("Cancelled")
            return tools.execute(root, name, args, job["model"], cancelled, self.repo)

    @staticmethod
    def archive(db, job, action):
        project, name, result = job["project"], action["tool"], action["result"]
        if name in {"research", "save_source", "save_script"}:
            kind = "script" if name == "save_script" else "source"
            action["record"] = record(db, project, kind, result)
        if name == "render_video":
            manifest = dict(board=action["args"], output=result, step=action["id"],
                            **action["context"], job=job["id"],
                            model=job["model"] if not job["tool"] else None, modelDigest=job["modelDigest"],
                            profile=job["profile"], mode=job["mode"], approved=action.get("approved"))
            action["record"] = record(db, project, "version", manifest)
