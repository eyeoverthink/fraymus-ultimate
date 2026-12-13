"""An independent local encoder survives a web process restart.

Each effect has a SQLite writer lock. A new coordinator can rejoin the same
export, never two simultaneous encoders for the same request. Ambiguous failures
of the encoder itself stop for review rather than replaying the operation.
"""
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
from contextlib import closing

from spine.inference import dump


def encode(folder):
    from apps.media import render
    with closing(sqlite3.connect(folder / "effect.db", timeout=600)) as db:
        db.execute("create table if not exists receipt(status text, result text)")
        db.execute("begin immediate")
        if db.execute("select 1 from receipt").fetchone():
            return
        db.execute("insert into receipt values ('running','{}')")
        db.commit()
        try:
            cancel = (folder / "cancel").exists
            if cancel():
                raise ValueError("Cancelled")
            board = json.loads((folder / "board.json").read_text("utf8"))
            value = render(folder.parent.parent, board, cancel)
            state = ("done", dump(value))
        except Exception as exc:
            state = ("failed", dump({"error": str(exc)[:800]}))
        db.execute("update receipt set status=?,result=?", state)
        db.commit()


def export(root, step, board, cancelled):
    folder = root.resolve() / "exports" / step
    folder.mkdir(parents=True, exist_ok=True)
    request = folder / "board.json"
    with closing(sqlite3.connect(folder / "effect.db")) as db:
        db.execute("begin immediate")
        db.execute("create table if not exists receipt(status text, result text)")
        existing = db.execute("select status from receipt").fetchone()
        if not request.exists() and not existing:
            staging = request.with_suffix(".tmp")
            staging.write_text(dump(board), "utf8")
            os.replace(staging, request)
        if not request.exists() or request.read_text("utf8") != dump(board):
            raise ValueError("Export manifest mismatch")
        db.commit()
    proc = None
    if not existing:
        with (folder / "worker.log").open("ab") as log:
            proc = subprocess.Popen([sys.executable, "-m", "spine.export", str(folder)],
                                    cwd=Path(__file__).resolve().parents[1], stdin=subprocess.DEVNULL,
                                    stdout=log, stderr=subprocess.STDOUT,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                                    start_new_session=os.name != "nt")
    deadline = time.monotonic() + 900
    while time.monotonic() < deadline:
        if cancelled():
            (folder / "cancel").touch()
        try:
            with closing(sqlite3.connect(folder / "effect.db")) as db:
                row = db.execute("select status,result from receipt").fetchone()
        except sqlite3.OperationalError:
            row = None
        if row and row[0] != "running":
            result = json.loads(row[1])
            if proc:
                proc.wait(timeout=10)
            if row[0] != "done":
                raise ValueError(result["error"])
            return result
        if proc and proc.poll():
            raise ValueError("Encoder exited without a final receipt. Review worker.log before retrying.")
        time.sleep(.25)
    (folder / "cancel").touch()
    raise ValueError("Export outcome uncertain. Review the receipt before resubmitting.")


if __name__ == "__main__":
    encode(Path(sys.argv[1]))
