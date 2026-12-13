from pathlib import Path
import subprocess
import wave

import pytest
from PIL import Image

from apps.media import render, sha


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
    assert second["audio"] == first["audio"]
    assert second["audioReused"]
    assert second["shots"][0]["sha256"] == first["shots"][0]["sha256"]
    assert second["shots"][2]["sha256"] == first["shots"][2]["sha256"]


def test_trim_preserves_motion_and_cache_tracks_input_bytes(tmp_path):
    assets = tmp_path / "assets"
    assets.mkdir()
    # Only the second second changes colour. A frozen frame or ignored trim fails.
    src = assets / "take.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                    "color=green:s=160x90:r=30:d=1[g];color=red:s=160x90:r=30:d=0.5[r];"
                    "color=blue:s=160x90:r=30:d=0.5[b];[g][r][b]concat=n=3:v=1:a=0",
                    "-c:v", "libx264", str(src)], check=True)
    still = assets / "still.png"
    Image.new("RGB", (48, 64), "white").save(still)
    board = dict(title="Cut", aspect="16:9", shots=[
        dict(prompt="Change", asset=src.name, trim=1, duration=1, caption="Colour"),
        dict(prompt="Card", asset=still.name, duration=1, zoom=[1, 1.1]),
    ])
    result = render(tmp_path, board, lambda: False)
    assert result["frames"] == 48
    assert result["shots"][0]["assetSha256"] == sha(src.read_bytes())
    pixels = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(assets / result["video"]),
                                      "-vf", "crop=8:8,scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
    assert pixels[0] > 200 and pixels[3*20+2] > 200
    Image.new("RGB", (48, 64), "yellow").save(still)
    next_cut = render(tmp_path, board, lambda: False)
    assert [shot["reused"] for shot in next_cut["shots"]] == [True, False]
    assert result["video"] != next_cut["video"]
    (assets / next_cut["shots"][0]["clip"]).write_bytes(b"broken")
    repaired = render(tmp_path, board, lambda: False)
    assert not repaired["shots"][0]["reused"]
    assert repaired["sha256"] == next_cut["sha256"]
    board["shots"][0]["trim"] = 1.75
    with pytest.raises(ValueError, match="shorter"):
        render(tmp_path, board, lambda: False)
    board["shots"][0]["freeze"] = True
    hold = render(tmp_path, board, lambda: False)
    assert hold["shots"][0]["freeze"] and hold["shots"][1]["reused"]
    with Image.open(assets / hold["shots"][0]["thumbnail"]) as thumb:
        assert thumb.getpixel((640, 360))[2] > 200


def test_uploaded_wav_padded_but_never_truncated(tmp_path):
    assets = tmp_path / "assets"
    assets.mkdir()
    audio = assets / "track.wav"
    Image.new("RGB", (30, 30), "blue").save(assets / "card.jpg")
    board = dict(title="Audio", aspect="1:1", audio=audio.name, narration="Ignored",
                 shots=[dict(prompt="Card", duration=1, asset="card.jpg")])
    def write_track(samples):
        with wave.open(str(audio), "wb") as wav:
            wav.setparams((1, 2, 8000, 0, "NONE", ""))
            wav.writeframes(b"\0\0" * samples)
    write_track(8300)
    with pytest.raises(ValueError, match="longer"):
        render(tmp_path, board, lambda: False)
    write_track(1800)
    result = render(tmp_path, board, lambda: False)
    assert result["audioSha256"] == sha(audio.read_bytes())
    duration = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "a",
                                        "-show_entries", "stream=duration", "-of", "csv=p=0",
                                        str(assets / result["video"])])
    assert float(duration) == pytest.approx(1, abs=0.01)


@pytest.mark.parametrize("extra", [{"trim": 0.5}, {"zoom": [1, 10]}, {"zoom": [1]}, {"asset": "audio.wav"}])
def test_invalid_edits_rejected(tmp_path, extra):
    with pytest.raises(ValueError):
        render(tmp_path, dict(title="Invalid", aspect="1:1", shots=[dict(prompt="A", duration=1, **extra)]),
               lambda: False)
