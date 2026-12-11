#!/usr/bin/env python3
"""Local, offline video maker: voiceover (Piper) + captions (faster-whisper) + title card (Pillow) -> MP4 (ffmpeg).

  make_video.py --text "What to say" --title "Card title" --out /work/videos/clip.mp4 [--size 1080x1920] [--bg "#101828"]
                [--image bg.png] [--no-burn]

Writes clip.mp4, clip.wav, clip.srt and clip.png next to --out, logs a receipt, prints JSON with the transcript.
"""
import argparse, json, os, subprocess, sys, wave

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import receipts  # noqa: E402


def tts(text, wav, voice):
    try:
        from piper_tts import PiperVoice
    except ImportError:
        from piper import PiperVoice
    v = PiperVoice.load(voice)
    with wave.open(wav, "wb") as wf:
        if hasattr(v, "synthesize_wav"):
            v.synthesize_wav(text, wf)
        else:
            v.synthesize(text, wf)


def stt(wav, model):
    from faster_whisper import WhisperModel
    m = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=int(os.environ.get("OMP_NUM_THREADS", 2)))
    # decode with ffmpeg to 16 kHz mono PCM ourselves (no PyAV: its API drifts between versions)
    import numpy as np
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", wav, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
                         check=True, capture_output=True).stdout
    audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    segs, _ = m.transcribe(audio, beam_size=1, language="en")
    return [(s.start, s.end, s.text.strip()) for s in segs]


def ts(t):
    ms = int(round(t * 1000)); h, ms = divmod(ms, 3600000); m, ms = divmod(ms, 60000); s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"


def card(path, size, title, bg, image):
    from PIL import Image, ImageDraw, ImageFont
    w, h = size
    im = Image.open(image).convert("RGB").resize(size) if image else Image.new("RGB", size, bg)
    d = ImageDraw.Draw(im)
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", max(28, w // 16))
    words, lines, cur = title.split(), [], ""
    for wd in words:
        t = (cur + " " + wd).strip()
        if d.textlength(t, font=font) > w * 0.85 and cur:
            lines.append(cur); cur = wd
        else:
            cur = t
    lines.append(cur)
    lh = font.size * 1.25; y = h * 0.38 - lh * len(lines) / 2
    for ln in lines:
        d.text(((w - d.textlength(ln, font=font)) / 2, y), ln, font=font, fill="white"); y += lh
    im.save(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--text", required=True); ap.add_argument("--title", default="")
    ap.add_argument("--out", required=True); ap.add_argument("--size", default="1280x720")
    ap.add_argument("--bg", default="#101828"); ap.add_argument("--image")
    ap.add_argument("--voice", default=os.environ.get("PIPER_VOICE", "/opt/models/piper/en_US-lessac-medium.onnx"))
    ap.add_argument("--whisper", default=os.environ.get("WHISPER_MODEL", "/opt/models/whisper/tiny.en"))
    ap.add_argument("--no-burn", action="store_true")
    a = ap.parse_args()
    size = tuple(int(x) for x in a.size.lower().split("x"))
    base = os.path.splitext(a.out)[0]; os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    wav, srt, png = base + ".wav", base + ".srt", base + ".png"
    tts(a.text, wav, a.voice)
    segs = stt(wav, a.whisper)
    with open(srt, "w") as f:
        for i, (s, e, t) in enumerate(segs, 1):
            f.write(f"{i}\n{ts(s)} --> {ts(e)}\n{t}\n\n")
    card(png, size, a.title or a.text[:60], a.bg, a.image)
    fs = max(14, size[1] // 30)
    vf = [] if a.no_burn else ["-vf", f"subtitles={srt}:force_style='FontName=DejaVu Sans,FontSize={fs // 2 + 6},Outline=2,MarginV=40'"]
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-loop", "1", "-i", png, "-i", wav, *vf, "-c:v", "libx264",
           "-tune", "stillimage", "-pix_fmt", "yuv420p", "-r", "30", "-c:a", "aac", "-b:a", "128k", "-shortest", a.out]
    subprocess.run(cmd, check=True)
    transcript = " ".join(t for _, _, t in segs)
    r = receipts.append("make_video", inputs=[a.text], outputs=[a.out, wav, srt], meta={"size": a.size},
                        note="transcript: " + transcript[:150])
    print(json.dumps({"mp4": a.out, "wav": wav, "srt": srt, "transcript": transcript, "receipt": r["hash"]}))


if __name__ == "__main__":
    main()
