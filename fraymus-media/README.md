# fraymus-media (Phase 2: Creative Media Stack)

| Profile | Service | Container | Port |
|---|---|---|---|
| gpu | ComfyUI (FLUX, Qwen-Image, Wan, LTX, diffusion LoRAs; CUDA 12.8 / PyTorch cu128, Blackwell-ready) | fraymus-comfyui | 127.0.0.1:8188 |
| audio | Speaches (faster-whisper STT + Kokoro TTS, OpenAI-compatible `/v1/audio/*`) | fraymus-speaches | 127.0.0.1:8010 |
| worker | Headless Blender 3.4 (`bpy`) + FFmpeg 5.1, built locally from `worker/Dockerfile`, `network_mode: none` | fraymus-media-worker | none |

```bash
./prep.sh                                                  # data/, mode-600 .env with a generated SPEACHES_API_KEY
docker compose --profile audio --profile worker up -d     # CPU-friendly parts
docker compose --profile gpu up -d                         # ComfyUI, needs an NVIDIA GPU + nvidia-container-toolkit
sudo ./isolate.sh                                          # Linux: fence fraymus_agent off from fraymus-media
```

- **Speaches** needs `Authorization: Bearer $SPEACHES_API_KEY` on every route, `/health` included. Load the models once:
  `POST /v1/models/Systran/faster-whisper-small` and `POST /v1/models/speaches-ai/Kokoro-82M-v1.0-ONNX`
  (TTS voice e.g. `af_heart`, `response_format: wav`).
- **Worker** smoke test: `docker exec fraymus-media-worker blender --background --factory-startup --python /opt/fraymus/smoke_bpy.py`
  writes `/jobs/smoke.glb` and `/jobs/smoke.obj`; `ffmpeg` muxes `.wav` + video into `.mp4` in `/jobs` (`MEDIA_JOBS_DIR`).
- Own `fraymus-media` network (the worker has no network at all). fraymus-home already runs `fraymus_comfy_relay`
  (host 127.0.0.1:18188, container 8188/9188), so host port 8188 is free for this ComfyUI; change `COMFYUI_PORT` if needed.
- ComfyUI, Unsloth and Ollama share one GPU; on a 12 GB card load one big model at a time.
