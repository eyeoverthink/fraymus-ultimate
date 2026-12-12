# fraymus-media worker: headless Blender (bpy) + FFmpeg, built locally (small, no desktop/VNC).
FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends blender ffmpeg python3 python3-numpy ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 1000 fraymus && mkdir -p /jobs && chown fraymus /jobs
USER fraymus
WORKDIR /jobs
COPY smoke_bpy.py /opt/fraymus/smoke_bpy.py
ENTRYPOINT ["sleep", "infinity"]
