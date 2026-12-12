set -e
V=/work/.verify
echo "[2.0] $(ffmpeg -version | head -1)"
python3 /work/tools/make_video.py --text "Maestro can now make videos on this machine, fully offline." \
  --title "Stage two: video" --size 1280x720 --out $V/stage2.mp4 > $V/stage2.json
cat $V/stage2.json
ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,duration -of compact $V/stage2.mp4
python3 - <<'PY'
import json, subprocess
j = json.load(open("/work/.verify/stage2.json"))
p = json.loads(subprocess.check_output(["ffprobe","-v","error","-show_streams","-of","json","/work/.verify/stage2.mp4"]))
types = sorted(s["codec_type"] for s in p["streams"])
assert types == ["audio","video"], types
assert "video" in j["transcript"].lower() or "offline" in j["transcript"].lower(), j["transcript"]
print("[2.1] streams", types, "| transcript round-trip ok")
PY
python3 /work/tools/receipts.py log --action verify:stage2 --out $V/stage2.mp4 --out $V/stage2.srt --note "ffprobe video+audio ok"
python3 /work/tools/receipts.py verify
echo STAGE2 PASS
