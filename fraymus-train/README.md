# fraymus-train (Phase 3: Training & Remote) - template, not started yet

| Profile | Service | Container | Port |
|---|---|---|---|
| train | Unsloth (CUDA): LoRA, QLoRA, GRPO, DPO, GGUF/FP8 export | fraymus-unsloth | 127.0.0.1:8888 (Jupyter) |
| tunnel | Cloudflare Tunnel (opt-in remote HTTPS) | fraymus-cloudflared | none |

```bash
./prep.sh
docker compose --profile train up -d      # NVIDIA GPU + nvidia-container-toolkit; large CUDA image
docker compose --profile tunnel up -d     # only after CLOUDFLARE_TUNNEL_TOKEN is in .env
```
Port 8888 is free on fraymus-home; on a Mac running Scott-Studio (also 8888) change UNSLOTH_JUPYTER_PORT.
Training through the Mirror still needs the 008-G evidence gate; this stack only provides the trainer runtime.
Never route the tunnel to an unauthenticated service (the Mirror's remote guard requires a password >= 12 chars).
