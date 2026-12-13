"""Local storyboard → verified MP4. No external network; assets stay under the project."""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from typing import Callable

from PIL import Image, ImageDraw, ImageFont

FPS = 24
MOVES = ("still", "push", "pull", "pan-left", "pan-right")
ASPECTS = {"9:16": (720, 1280), "16:9": (1280, 720), "1:1": (960, 960)}
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|jpg|jpeg|mp4|wav)$", re.I)


def dump(obj) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def run(argv, cancelled: Callable[[], bool], timeout=120):
    require(shutil.which(argv[0]) or Path(argv[0]).exists(), f"{argv[0]} is not installed")
    with tempfile.TemporaryFile() as out:
        proc = subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            while proc.poll() is None:
                require(not cancelled(), "Cancelled")
                require(out.tell() < 4_000_000, "Encoder log overflow")
            out.seek(0)
            log = out.read().decode("utf8", "replace")
            require(proc.returncode == 0, f"Encoder failed: {log[-800:]}")
            return log
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)


def probe(path: Path) -> dict:
    raw = subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
        timeout=30,
    )
    data = json.loads(raw)
    video = next(s for s in data["streams"] if s["codec_type"] == "video")
    audio = next((s for s in data["streams"] if s["codec_type"] == "audio"), None)
    frames = int(video.get("nb_frames") or round(float(video["duration"]) * FPS))
    return {
        "width": int(video["width"]),
        "height": int(video["height"]),
        "frames": frames,
        "codec": video["codec_name"],
        "audio": audio["codec_name"] if audio else None,
        "bytes": int(data["format"]["size"]),
        "sha256": sha(path.read_bytes()),
    }


def publish(assets: Path, data: bytes, ext: str) -> str:
    name = sha(data) + ext
    target = assets / name
    if not target.exists():
        tmp = target.with_suffix(target.suffix + ".part")
        tmp.write_bytes(data)
        os.replace(tmp, target)
    return name


def font(size: int):
    for path in (
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def paint(prompt: str, seed: int, size: tuple[int, int]) -> Image.Image:
    """Procedural greenhouse / storyboard stills — no network, no model weights."""
    w, h = size
    rng = seed * 2654435761 & 0xFFFFFFFF
    def rnd():
        nonlocal rng
        rng = (1103515245 * rng + 12345) & 0x7FFFFFFF
        return rng / 0x7FFFFFFF

    img = Image.new("RGB", size)
    px = img.load()
    warm = "sunrise" in prompt.lower() or "greenhouse" in prompt.lower() or "solar" in prompt.lower()
    for y in range(h):
        t = y / max(h - 1, 1)
        if warm:
            r = int(18 + 70 * (1 - t) + 40 * t)
            g = int(28 + 50 * (1 - t) + 90 * t)
            b = int(48 + 90 * (1 - t) + 40 * t)
        else:
            r = int(24 + 20 * t)
            g = int(28 + 24 * t)
            b = int(36 + 30 * t)
        for x in range(w):
            n = int(8 * math.sin((x + seed) * 0.01) * math.cos(y * 0.008))
            px[x, y] = (max(0, min(255, r + n)), max(0, min(255, g + n // 2)), max(0, min(255, b)))

    draw = ImageDraw.Draw(img, "RGBA")
    text = prompt.lower()
    if "wide" in text or "reveal" in text or "greenhouse" in text:
        # Glasshouse silhouette
        base = h * 0.62
        left, right = w * 0.12, w * 0.88
        roof = h * 0.34
        glass = [(left, base), (left, roof + 40), ((left + right) / 2, roof), (right, roof + 40), (right, base)]
        draw.polygon(glass, fill=(120, 170, 150, 90), outline=(220, 235, 210, 180))
        for i in range(5):
            x = left + (right - left) * i / 4
            draw.line([(x, base), (x, roof + 30 + abs(i - 2) * 8)], fill=(200, 220, 200, 120), width=2)
        draw.ellipse([w * 0.62, h * 0.12, w * 0.86, h * 0.28], fill=(255, 210, 120, 180))
    if "seedling" in text or "pan" in text:
        for i in range(14):
            x = w * (0.08 + 0.06 * i + 0.01 * rnd())
            y = h * (0.55 + 0.08 * rnd())
            draw.ellipse([x - 18, y - 8, x + 18, y + 14], fill=(70, 55, 40, 200))
            draw.line([(x, y), (x, y - 40 - 20 * rnd())], fill=(90, 150, 80, 220), width=3)
            tip = y - 50 - 10 * rnd()
            draw.ellipse([x - 10, tip - 6, x + 10, tip + 10], fill=(130, 190, 110, 200))
    if "close" in text or "macro" in text or "push" in text:
        cx, cy = w * 0.5, h * 0.55
        draw.ellipse([cx - 90, cy - 40, cx + 90, cy + 70], fill=(60, 45, 30, 220))
        draw.line([(cx, cy), (cx, cy - 120)], fill=(80, 140, 70, 255), width=6)
        draw.ellipse([cx - 28, cy - 150, cx + 28, cy - 100], fill=(150, 210, 120, 230))
        draw.arc([cx - 50, cy - 160, cx + 10, cy - 90], 200, 340, fill=(110, 180, 90, 220), width=5)
        draw.arc([cx - 10, cy - 160, cx + 50, cy - 90], 200, 340, fill=(110, 180, 90, 220), width=5)

    label = prompt.strip()[:72] or "shot"
    draw.rectangle([24, h - 110, w - 24, h - 28], fill=(10, 12, 14, 150))
    draw.text((36, h - 92), label, fill=(235, 230, 220, 255), font=font(max(18, w // 42)))
    return img


def crop_frame(base: Image.Image, move: str, t: float, out: tuple[int, int]) -> Image.Image:
    bw, bh = base.size
    ow, oh = out
    scale = 1.18 if move in ("push", "pull") else 1.12
    cw, ch = int(ow * scale), int(oh * scale)
    cx, cy = bw // 2, bh // 2
    if move == "push":
        s = 1.0 + 0.12 * t
        cw, ch = int(cw / s), int(ch / s)
    elif move == "pull":
        s = 1.12 - 0.12 * t
        cw, ch = int(cw / s), int(ch / s)
    elif move == "pan-left":
        cx = int(bw * (0.55 - 0.1 * t))
    elif move == "pan-right":
        cx = int(bw * (0.45 + 0.1 * t))
    left = max(0, min(bw - cw, cx - cw // 2))
    top = max(0, min(bh - ch, cy - ch // 2))
    return base.crop((left, top, left + cw, top + ch)).resize(out, Image.Resampling.LANCZOS)


def write_clip(assets: Path, shot: dict, size: tuple[int, int], cancelled) -> dict:
    duration = shot["duration"]
    frames = duration * FPS
    work = Path(tempfile.mkdtemp(prefix="fraymus-shot-"))
    try:
        if shot.get("asset"):
            src = assets / shot["asset"]
            require(NAME.match(shot["asset"]) and src.is_file(), "Shot asset must be a local basename under assets/")
            require(src.resolve().parent == assets.resolve(), "Asset path escape blocked")
            if src.suffix.lower() in {".png", ".jpg", ".jpeg"}:
                base = Image.open(src).convert("RGB").resize((int(size[0] * 1.2), int(size[1] * 1.2)))
            else:
                # still from video input via ffmpeg
                still = work / "still.jpg"
                run(["ffmpeg", "-y", "-i", str(src), "-vf", f"scale={size[0]*12//10}:{size[1]*12//10}:force_original_aspect_ratio=increase,crop={size[0]*12//10}:{size[1]*12//10}",
                     "-frames:v", "1", str(still)], cancelled)
                base = Image.open(still).convert("RGB")
        else:
            base = paint(shot["prompt"], shot["seed"], (int(size[0] * 1.25), int(size[1] * 1.25)))

        for i in range(frames):
            require(not cancelled(), "Cancelled")
            frame = crop_frame(base, shot["move"], i / max(frames - 1, 1), size)
            if shot.get("caption"):
                draw = ImageDraw.Draw(frame, "RGBA")
                draw.rectangle([20, size[1] - 90, size[0] - 20, size[1] - 24], fill=(0, 0, 0, 140))
                draw.text((32, size[1] - 78), shot["caption"][:90], fill=(245, 240, 230), font=font(22))
            frame.save(work / f"f{i:05d}.jpg", quality=92)

        out = work / "clip.mp4"
        run(["ffmpeg", "-y", "-framerate", str(FPS), "-i", str(work / "f%05d.jpg"),
             "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(FPS), "-movflags", "+faststart", str(out)], cancelled)
        thumb = work / "thumb.jpg"
        crop_frame(base, "still", 0, size).save(thumb, quality=90)
        clip_name = publish(assets, out.read_bytes(), ".mp4")
        thumb_name = publish(assets, thumb.read_bytes(), ".jpg")
        info = probe(assets / clip_name)
        require(info["codec"] == "h264" and info["frames"] == frames and info["width"] == size[0]
                and info["height"] == size[1], "Clip failed verification")
        return {"clip": clip_name, "thumbnail": thumb_name, "sha256": info["sha256"],
                "frames": frames, "duration": duration, "reused": False, **{k: shot[k] for k in ("prompt", "move", "seed")}}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def narration_wav(assets: Path, text: str, cancelled) -> str | None:
    if not text:
        return None
    require(len(text) <= 280, "Narration too long for this short preview")
    work = Path(tempfile.mkdtemp(prefix="fraymus-voice-"))
    try:
        wav = work / "n.wav"
        # Offline Windows SAPI — text passed via stdin encoding, not interpolated into shell.
        script = work / "speak.ps1"
        script.write_text(
            "$ErrorActionPreference='Stop'\n"
            "Add-Type -AssemblyName System.Speech\n"
            "$s=New-Object System.Speech.Synthesis.SpeechSynthesizer\n"
            "$s.SetOutputToWaveFile($args[0])\n"
            "$s.Speak([Console]::In.ReadToEnd())\n"
            "$s.Dispose()\n",
            encoding="utf-8",
        )
        proc = subprocess.Popen(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script), str(wav)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        out, _ = proc.communicate(text.encode("utf-8"), timeout=60)
        require(not cancelled(), "Cancelled")
        require(proc.returncode == 0 and wav.exists(), f"Narration failed: {out[-400:]}")
        return publish(assets, wav.read_bytes(), ".wav")
    finally:
        shutil.rmtree(work, ignore_errors=True)


def render(root: Path, board: dict, cancelled: Callable[[], bool]) -> dict:
    require(isinstance(board, dict), "Board must be an object")
    title = board.get("title")
    aspect = board.get("aspect")
    shots = board.get("shots")
    require(isinstance(title, str) and 0 < len(title.strip()) <= 120, "Invalid title")
    require(aspect in ASPECTS, "aspect must be 9:16, 16:9, or 1:1")
    require(isinstance(shots, list) and 1 <= len(shots) <= 6, "Provide 1–6 shots")
    size = ASPECTS[aspect]
    assets = (root / "assets").resolve()
    assets.mkdir(parents=True, exist_ok=True)

    cleaned = []
    total = 0
    for raw in shots:
        require(isinstance(raw, dict), "Each shot must be an object")
        prompt = raw.get("prompt")
        duration = raw.get("duration")
        move = raw.get("move", "still")
        seed = raw.get("seed", 1)
        require(isinstance(prompt, str) and 0 < len(prompt.strip()) <= 600, "Invalid prompt")
        require(type(duration) in (int, float) and 1 <= duration <= 10 and float(duration).is_integer(),
                "Shot duration must be an integer 1–10")
        duration = int(duration)
        require(move in MOVES, "Unknown camera move")
        require(type(seed) is int and 0 <= seed <= 2147483647, "Invalid seed")
        total += duration
        shot = {"prompt": prompt.strip(), "duration": duration, "move": move, "seed": seed}
        if raw.get("caption"):
            require(isinstance(raw["caption"], str) and len(raw["caption"]) <= 160, "Caption too long")
            shot["caption"] = raw["caption"]
        if raw.get("asset"):
            require(isinstance(raw["asset"], str) and NAME.match(raw["asset"]), "Invalid asset basename")
            shot["asset"] = raw["asset"]
        if "trim" in raw and raw["trim"] is not None:
            require(type(raw["trim"]) in (int, float) and 0 <= float(raw["trim"]) < duration, "Invalid trim")
            shot["trim"] = float(raw["trim"])
        cleaned.append(shot)
    require(total <= 30, "Preview exceeds 30 seconds")

    # Content-addressed clip cache keyed by shot + size
    rendered = []
    for shot in cleaned:
        require(not cancelled(), "Cancelled")
        key = sha(dump({"shot": shot, "size": size, "fps": FPS}).encode())
        cache = assets / f"clipcache-{key}.json"
        if cache.exists():
            meta = json.loads(cache.read_text("utf8"))
            if (assets / meta["clip"]).is_file() and (assets / meta["thumbnail"]).is_file():
                meta = dict(meta, reused=True)
                rendered.append(meta)
                continue
        meta = write_clip(assets, shot, size, cancelled)
        cache.write_text(dump(meta), "utf8")
        rendered.append(meta)

    narration = board.get("narration") or ""
    require(isinstance(narration, str) and len(narration) <= 280, "Narration too long")
    audio_name = board.get("audio")
    if audio_name:
        require(isinstance(audio_name, str) and NAME.match(audio_name), "Invalid audio basename")
        require((assets / audio_name).is_file(), "Audio file missing")
    elif narration:
        audio_name = narration_wav(assets, narration, cancelled)

    work = Path(tempfile.mkdtemp(prefix="fraymus-edit-"))
    try:
        list_file = work / "list.txt"
        lines = []
        for meta in rendered:
            path = (assets / meta["clip"]).as_posix().replace("'", r"'\''")
            lines.append(f"file '{path}'")
        list_file.write_text("\n".join(lines) + "\n", "utf8")
        concat = work / "concat.mp4"
        run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(list_file),
             "-c", "copy", str(concat)], cancelled)

        final = work / "final.mp4"
        if audio_name:
            # Pad or reject by duration: if narration is longer than video, reject; else pad with silence end.
            audio = assets / audio_name
            probe_a = json.loads(subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(audio)],
                timeout=20,
            ))
            adur = float(probe_a["format"]["duration"])
            require(adur <= total + 0.35, "Narration longer than the video")
            run(["ffmpeg", "-y", "-i", str(concat), "-i", str(audio),
                 "-filter_complex", f"[1:a]apad=whole_dur={total}[a]",
                 "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-shortest",
                 "-movflags", "+faststart", str(final)], cancelled)
        else:
            shutil.copy2(concat, final)

        data = final.read_bytes()
        require(len(data) <= 64 * 1024 * 1024, "MP4 exceeds 64 MiB")
        name = publish(assets, data, ".mp4")
        info = probe(assets / name)
        require(info["codec"] == "h264" and info["width"] == size[0] and info["height"] == size[1],
                "Output failed verification")
        require(abs(info["frames"] - total * FPS) <= 2, "Unexpected frame count")
        if audio_name:
            require(info["audio"] == "aac", "Expected AAC audio")

        return {
            "video": name,
            "sha256": info["sha256"],
            "title": title.strip(),
            "aspect": aspect,
            "width": size[0],
            "height": size[1],
            "fps": FPS,
            "seconds": total,
            "frames": info["frames"],
            "narration": narration,
            "audio": audio_name,
            "shots": rendered,
            "bytes": info["bytes"],
        }
    finally:
        shutil.rmtree(work, ignore_errors=True)
