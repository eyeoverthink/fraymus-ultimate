# fraymus-media (Phase 2: Creative Media Stack) - template, not started yet

| Profile | Service | Container | Port |
|---|---|---|---|
| gpu | ComfyUI (FLUX, Qwen-Image, Wan, LTX, diffusion LoRAs) | fraymus-comfyui | 127.0.0.1:8188 |
| audio | Speaches (faster-whisper STT + Kokoro TTS, OpenAI-compatible `/v1/audio/*`) | fraymus-speaches | 127.0.0.1:8010 |
| worker | Headless Blender (`bpy`) + FFmpeg for .mp4/.wav muxing, visemes, .glb/.obj export | fraymus-media-worker | none |

```bash
./prep.sh
docker compose --profile audio --profile worker up -d     # CPU-friendly parts
docker compose --profile gpu up -d                         # ComfyUI, needs an NVIDIA GPU + nvidia-container-toolkit
```
Large images (ComfyUI CUDA, Blender); pull only when you are ready. Own `fraymus-media` network; on Linux fence it from
`fraymus_agent` the same way as fraymus-spine/isolate.sh. Note: fraymus-home already runs `fraymus_comfy_relay`
(host port 18188), so ComfyUI here uses 8188 on a host without that relay, or change COMFYUI_PORT.
