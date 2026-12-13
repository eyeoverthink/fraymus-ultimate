from pathlib import Path

import pytest

from factory import evolution


def test_propose_evaluate_promote_use_rollback(tmp_path: Path):
    proposed = evolution.execute(
        tmp_path,
        "propose_tool",
        {
            "name": "title_slug",
            "description": "Trim and slug a title",
            "recipe": [{"op": "trim"}, {"op": "slug"}],
            "fixtures": [
                {"input": "  Hello World  ", "expect": "hello-world"},
                {"input": "Solar Greenhouse", "expect": "solar-greenhouse"},
            ],
        },
        lambda: False,
    )
    evaluated = evolution.execute(
        tmp_path, "evaluate_tool",
        {"name": "title_slug", "version": proposed["version"]},
        lambda: False,
    )
    assert evaluated["status"] == "evaluated" and evaluated["failed"] == 0

    with pytest.raises(ValueError):
        evolution.execute(
            tmp_path, "promote_tool",
            {"name": "title_slug", "version": proposed["version"], "digest": "wrong"},
            lambda: False,
        )

    promoted = evolution.execute(
        tmp_path, "promote_tool",
        {"name": "title_slug", "version": proposed["version"], "digest": proposed["digest"]},
        lambda: False,
    )
    assert promoted["status"] == "promoted"
    used = evolution.execute(
        tmp_path, "use_tool",
        {"name": "title_slug", "input": "  Fresh Shoot "},
        lambda: False,
    )
    assert used["output"] == "fresh-shoot"
    listed = evolution.execute(tmp_path, "list_tools", {}, lambda: False)
    assert listed["tools"]["title_slug"]["active"] == proposed["version"]
