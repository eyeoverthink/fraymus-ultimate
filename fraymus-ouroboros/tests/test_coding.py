from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from factory import coding


def test_parallel_isolated_checkouts(tmp_path: Path):
    def work(task, title):
        return coding.execute(
            tmp_path,
            "landing_page",
            {"task": task, "title": title, "body": f"Body for {title}"},
            lambda: False,
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        a = pool.submit(work, "alpha", "Alpha Page")
        b = pool.submit(work, "beta", "Beta Page")
        ra, rb = a.result(), b.result()

    assert ra["tests"]["ok"] and rb["tests"]["ok"]
    assert "Alpha Page" in (tmp_path / "tasks/alpha/index.html").read_text("utf8")
    assert "Beta Page" in (tmp_path / "tasks/beta/index.html").read_text("utf8")
    assert "alpha" not in rb["diff"]
    assert "beta" not in ra["diff"]
    da = coding.execute(tmp_path, "diff", {"task": "alpha"}, lambda: False)
    db = coding.execute(tmp_path, "diff", {"task": "beta"}, lambda: False)
    assert da["diff"] != db["diff"]


def test_path_escape_blocked(tmp_path: Path):
    coding.execute(tmp_path, "checkout", {"task": "safe"}, lambda: False)
    try:
        coding.execute(tmp_path, "read_file", {"task": "safe", "path": "../x"}, lambda: False)
        assert False, "expected failure"
    except ValueError:
        pass


def test_parallel_clones_share_only_committed_source(tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    coding.git(source, "init")
    original = source / "index.html"
    original.write_text("committed", "utf8")
    base = coding.commit_files(source, "initial", "index.html")
    original.write_text("local changes", "utf8")
    before = coding.git(source, "status", "--porcelain")

    def build(task):
        return coding.execute(tmp_path, "landing_page", dict(task=task, title=task, body="<literal>"),
                              lambda: False, repo=source)

    with ThreadPoolExecutor(max_workers=2) as pool:
        a, b = pool.map(build, ["north", "south"])
    for result, other in ((a, b), (b, a)):
        assert result["base"] == base != result["head"]
        assert result["tests"]["ok"] and result["tests"]["checks"]
        assert "&lt;literal&gt;" in result["diff"] and "-committed" in result["diff"]
        assert result["task"] in result["diff"] and other["task"] not in result["diff"]
        folder = tmp_path / "tasks" / result["task"]
        assert not coding.git(folder, "remote").strip()
        assert not coding.git(folder, "status", "--porcelain").strip()
    assert coding.git(source, "status", "--porcelain") == before
    assert original.read_text("utf8") == "local changes"
    assert not (source / ".git-home").exists()
