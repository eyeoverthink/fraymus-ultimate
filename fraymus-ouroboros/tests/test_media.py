from pathlib import Path

from apps.media import render


DEMO = {
    "title": "Solar greenhouse at sunrise",
    "aspect": "9:16",
    "narration": "Each morning starts with a little more light.",
    "shots": [
        {"prompt": "Wide reveal of a solar greenhouse at sunrise", "duration": 3, "move": "push", "seed": 11, "caption": "Wide"},
        {"prompt": "Pan over seedlings in warm morning light", "duration": 3, "move": "pan-right", "seed": 22, "caption": "Seedlings"},
        {"prompt": "Close-up push on a sprout catching first light", "duration": 3, "move": "push", "seed": 33, "caption": "Macro"},
    ],
}


def test_render_and_shot_reuse(tmp_path: Path):
    first = render(tmp_path, DEMO, lambda: False)
    assert first["width"] == 720 and first["height"] == 1280
    assert first["seconds"] == 9
    assert (tmp_path / "assets" / first["video"]).is_file()
    assert all(not s["reused"] for s in first["shots"])

    retake = dict(DEMO)
    retake["shots"] = [dict(s) for s in DEMO["shots"]]
    retake["shots"][1] = dict(retake["shots"][1], seed=99, prompt="Pan over seedlings after misting")
    second = render(tmp_path, retake, lambda: False)
    assert second["shots"][0]["reused"] is True
    assert second["shots"][2]["reused"] is True
    assert second["shots"][1]["reused"] is False
    assert second["video"] != first["video"]
