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
import time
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
        deadline = time.monotonic() + timeout
        try:
            while proc.poll() is None:
                require(not cancelled(), "Cancelled")
                require(time.monotonic() < deadline, "Encoder timed out")
                require(os.fstat(out.fileno()).st_size < 4_000_000, "Encoder log overflow")
                time.sleep(.04)
            out.seek(0)
            log = out.read().decode("utf8", "replace")
            require(proc.returncode == 0, f"Encoder failed: {log[-800:]}")
            return log
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)


def probe(path: Path) -> dict:
    require(path.stat().st_size <= 64 * 1024**2, "MP4 exceeds 64 MiB")
    raw = subprocess.check_output(
        ["ffprobe", "-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", str(path)],
        timeout=30,
    )
    data = json.loads(raw)
    video = next((s for s in data["streams"] if s["codec_type"] == "video"), None)
    require(video, "Source shorter than trim + shot duration or missing video")
    audio = next((s for s in data["streams"] if s["codec_type"] == "audio"), None)
    frames = int(video["nb_read_frames"])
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
    if not valid_blob(assets, name, ext):
        with tempfile.NamedTemporaryFile(dir=assets, delete=False) as tmp:
            tmp.write(data)
        os.replace(tmp.name, target)
    return name


def valid_blob(assets, name, ext):
    if not isinstance(name, str) or not re.fullmatch(r"[a-f0-9]{64}" + re.escape(ext), name):
        return False
    file = assets / name
    return (file.is_file() and not file.is_symlink() and file.stat().st_size <= 64 * 1024**2
            and sha(file.read_bytes()) == file.stem)


def asset_hash(assets, name, audio=False):
    require(isinstance(name, str) and NAME.fullmatch(name), "Invalid asset basename")
    file = assets / name
    require((file.suffix.lower() == ".wav") == audio, "Select a WAV track or a visual shot asset")
    require(file.is_file() and not file.is_symlink() and file.resolve().parent == assets,
            "Missing project asset")
    require(0 < file.stat().st_size <= 64 * 1024**2, "Invalid asset size")
    value = sha(file.read_bytes())
    if re.fullmatch(r"[a-f0-9]{64}", file.stem):
        require(value == file.stem, "Project asset hash mismatch")
    return value


def font(size: int):
    for path in (
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default(size=size)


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


def camera(shot, size, frames, moving):
    w, h = size
    move = shot["move"]
    presets = {"push": (1, 1.16), "pull": (1.16, 1), "still": (1, 1)}
    start, end = shot.get("zoom", presets.get(move, (1.16, 1.16)))
    t = f"on/{frames - 1}"
    x = {"pan-left": f"1-{t}", "pan-right": t}.get(move, "0.5")
    # A still expands into the entire shot. A moving input contributes one frame per tick.
    return (f"crop='min(iw,ih*{w}/{h})':'min(ih,iw*{h}/{w})',scale={2*w}:{2*h},"
            f"format=yuv444p,zoompan=z='{start}+({end}-{start})*{t}':"
            f"x='(iw-iw/zoom)*({x})':y='(ih-ih/zoom)/2':d={1 if moving else frames}:"
            f"s={w}x{h}:fps={FPS},setsar=1,format=yuv420p")


def caption_layer(text, size, path):
    # Render as pixels, never splice user text into filter expressions.
    w, h = size
    layer = Image.new("RGBA", size)
    draw = ImageDraw.Draw(layer)
    face = font(max(22, w // 40))
    lines, line = [], ""
    for char in text:
        if char == "\n" or draw.textlength(line + char, font=face) > w - 96:
            lines.append(line)
            line = ""
        if char != "\n":
            line += char
    lines.append(line)
    require(len(lines) <= 6, "Caption needs more than six lines")
    y = h - 48 - len(lines) * (face.size + 9)
    draw.rounded_rectangle([24, y-12, w-24, h-36], 12, fill=(0, 0, 0, 175))
    draw.multiline_text((w//2, y), "\n".join(lines), font=face, fill="white",
                        align="center", anchor="ma", spacing=6)
    layer.save(path)


def write_clip(assets: Path, shot: dict, size: tuple[int, int], cancelled) -> dict:
    duration = shot["duration"]
    frames = duration * FPS
    work = Path(tempfile.mkdtemp(prefix="fraymus-shot-"))
    try:
        src = assets / shot["asset"] if shot.get("asset") else work / "board.png"
        if not shot.get("asset"):
            paint(shot["prompt"], shot["seed"], size).save(src)
        moving = src.suffix.lower() == ".mp4"
        demux = {".png": "png_pipe", ".jpg": "jpeg_pipe", ".jpeg": "jpeg_pipe", ".mp4": "mov"}
        inputs = ["-protocol_whitelist", "file", "-f", demux[src.suffix.lower()]]
        if moving:
            inputs += ["-ss", str(shot.get("trim", 0)), "-t", str(duration)]
        inputs += ["-i", str(src)]
        freeze = shot.get("freeze", False)
        chain = "[0:v]"
        if freeze:
            chain += "trim=end_frame=1,setpts=PTS-STARTPTS,"
        elif moving:
            chain += f"fps={FPS},"
        chain += camera(shot, size, frames, moving and not freeze)
        if shot.get("caption"):
            overlay = work / "caption.png"
            caption_layer(shot["caption"], size, overlay)
            inputs += ["-i", str(overlay)]
            chain += "[base];[base][1:v]overlay=0:0"
        out = work / "clip.mp4"
        run(["ffmpeg", "-v", "error", *inputs, "-filter_complex_threads", "2",
             "-filter_complex", chain + "[cut]", "-map", "[cut]", "-frames:v", str(frames),
             "-c:v", "libx264", "-threads", "2", "-preset", "veryfast", "-pix_fmt", "yuv420p",
             "-r", str(FPS), "-movflags", "+faststart", str(out)], cancelled)
        info = probe(out)
        require(info["frames"] == frames, "Source shorter than trim + shot duration")
        require(info["codec"] == "h264" and info["width"] == size[0]
                and info["height"] == size[1], "Clip failed verification")
        thumb = work / "thumb.jpg"
        run(["ffmpeg", "-v", "error", "-i", str(out), "-frames:v", "1", "-q:v", "2", str(thumb)], cancelled)
        clip_name = publish(assets, out.read_bytes(), ".mp4")
        thumb_name = publish(assets, thumb.read_bytes(), ".jpg")
        return {**shot, "clip": clip_name, "thumbnail": thumb_name, "sha256": info["sha256"],
                "frames": frames, "reused": False}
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
        try:
            out, _ = proc.communicate(text.encode("utf-8"), timeout=60)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            raise ValueError("Narration timed out") from None
        require(not cancelled(), "Cancelled")
        require(proc.returncode == 0 and wav.exists(), f"Narration failed: {out[-400:]}")
        return publish(assets, wav.read_bytes(), ".wav")
    finally:
        shutil.rmtree(work, ignore_errors=True)


def read_cache(path):
    try:
        value = json.loads(path.read_text("utf8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def save_cache(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(dump(data).encode())
    os.replace(tmp.name, path)


def render(root: Path, board: dict, cancelled: Callable[[], bool]) -> dict:
    started = time.monotonic()
    require(not cancelled(), "Cancelled")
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
            shot["assetSha256"] = asset_hash(assets, raw["asset"])
            shot["asset"] = raw["asset"]
        if "trim" in raw and raw["trim"] is not None:
            require(shot.get("asset", "").lower().endswith(".mp4") and
                    type(raw["trim"]) in (int, float) and 0 <= raw["trim"] <= 86400, "Invalid trim")
            shot["trim"] = float(raw["trim"])
        if "freeze" in raw:
            require(type(raw["freeze"]) is bool and shot.get("asset", "").lower().endswith(".mp4"),
                    "Frame references require an MP4")
            if raw["freeze"]:
                shot["freeze"] = True
        if "zoom" in raw:
            zoom = raw["zoom"]
            require(isinstance(zoom, list) and len(zoom) == 2 and
                    all(type(v) in (int, float) and 1 <= v <= 3 for v in zoom),
                    "Zoom needs two keyframes between 1 and 3")
            shot["zoom"] = zoom
        cleaned.append(shot)
    require(total <= 30, "Preview exceeds 30 seconds")

    narration = board.get("narration") or ""
    require(isinstance(narration, str) and len(narration) <= 280, "Narration too long")
    audio_name = board.get("audio")
    audio_reused = False
    voice = None
    if audio_name:
        asset_hash(assets, audio_name, audio=True)
        voice = "uploaded WAV"
    elif narration:
        voice = "Windows SAPI default"
        voice_key = sha(dump([voice, narration]).encode())
        receipt = assets / f"voice-{voice_key}.json"
        audio_name = read_cache(receipt).get("audio")
        audio_reused = valid_blob(assets, audio_name, ".wav")
        if not audio_reused:
            audio_name = narration_wav(assets, narration, cancelled)
            save_cache(receipt, {"audio": audio_name})
    if audio_name:
        audio = assets / audio_name
        probe_a = json.loads(run(["ffprobe", "-v", "error", "-f", "wav", "-show_entries",
                                  "format=duration", "-of", "json", str(audio)], cancelled, timeout=20))
        require(float(probe_a["format"]["duration"]) <= total, "Narration longer than the video")

    renderer = {"version": 3, "ffmpeg": run(["ffmpeg", "-version"], cancelled).splitlines()[0],
                "pillow": Image.__version__}
    rendered = []
    for shot in cleaned:
        require(not cancelled(), "Cancelled")
        key = sha(dump({"shot": shot, "size": size, "fps": FPS, "renderer": renderer}).encode())
        cache = assets / f"clipcache-{key}.json"
        meta = read_cache(cache)
        if (meta.get("key") == key and valid_blob(assets, meta.get("clip"), ".mp4")
                and valid_blob(assets, meta.get("thumbnail"), ".jpg")
                and meta.get("sha256") == Path(meta["clip"]).stem):
            rendered.append(dict(meta, reused=True))
            continue
        meta = write_clip(assets, shot, size, cancelled)
        meta["key"] = key
        save_cache(cache, meta)
        rendered.append(meta)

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
            run(["ffmpeg", "-y", "-i", str(concat), "-f", "wav", "-i", str(audio),
                 "-filter_complex", f"[1:a]apad=whole_dur={total}[a]",
                 "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-shortest",
                 "-movflags", "+faststart", str(final)], cancelled)
        else:
            shutil.copy2(concat, final)

        info = probe(final)
        require(info["codec"] == "h264" and info["width"] == size[0] and info["height"] == size[1],
                "Output failed verification")
        require(info["frames"] == total * FPS, "Unexpected frame count")
        if audio_name:
            require(info["audio"] == "aac", "Expected AAC audio")

        return {
            "video": publish(assets, final.read_bytes(), ".mp4"),
            "renderer": renderer,
            "renderMs": round((time.monotonic() - started) * 1000),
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
            "audioSha256": asset_hash(assets, audio_name, audio=True) if audio_name else None,
            "audioReused": audio_reused,
            "voice": voice,
            "shots": rendered,
            "bytes": info["bytes"],
        }
    finally:
        shutil.rmtree(work, ignore_errors=True)
