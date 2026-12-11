# Fraymus Ultimate: the sandbox image for Maestro's run_shell / execute_python (never pulled by the admin; built here).
# Four stages, each FROM the one before, built and verified in order by install/sandbox/stage.sh:
#   stage1  skills runtime + Playwright/Chromium      stage2  ffmpeg, Piper TTS, faster-whisper tiny.en, Pillow
#   stage3  Node 22 + npm + vercel CLI                 stage4  git + gh (token only from /work/.secrets/gh_token)
# The admin still runs every container read-only, as nobody, with every capability dropped and no Docker socket.
FROM node:22.23.5-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee AS nodesrc

FROM python:3.12-slim-bookworm AS stage1
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PYTHONDONTWRITEBYTECODE=1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl procps libatomic1 \
    && pip install playwright \
    && playwright install --with-deps chromium \
    && chmod -R a+rX /ms-playwright \
    && rm -rf /var/lib/apt/lists/*
# /work/tools/pylibs for every interpreter, even python -I (execute_python); a missing dir is simply skipped
RUN echo /work/tools/pylibs > "$(python3 -c 'import sysconfig;print(sysconfig.get_paths()["purelib"])')/fraymus-work.pth" \
    && ln -s /work /workspace
ENV PATH=/work/tools/bin:/work/tools/npm-global/bin:/usr/local/bin:/usr/bin:/bin \
    HOME=/work FRAYMUS_SKILLS=/work/skills FRAYMUS_RECEIPTS=/work/receipts/chain.jsonl
WORKDIR /work
USER 65534:65534

FROM stage1 AS stage2
USER root
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg espeak-ng fonts-dejavu-core fontconfig \
    && pip install Pillow piper-tts faster-whisper huggingface_hub \
    && mkdir -p /opt/models/piper /opt/models/whisper \
    && curl -fsSL -o /opt/models/piper/en_US-lessac-medium.onnx \
       https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx \
    && curl -fsSL -o /opt/models/piper/en_US-lessac-medium.onnx.json \
       https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json \
    && python3 -c "from huggingface_hub import snapshot_download as s; s('Systran/faster-whisper-tiny.en', local_dir='/opt/models/whisper/tiny.en')" \
    && rm -rf /opt/models/whisper/tiny.en/.cache \
    && chmod -R a+rX /opt/models && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*
ENV PIPER_VOICE=/opt/models/piper/en_US-lessac-medium.onnx WHISPER_MODEL=/opt/models/whisper/tiny.en \
    HF_HUB_OFFLINE=1 OMP_NUM_THREADS=2
USER 65534:65534

FROM stage2 AS stage3
USER root
COPY --from=nodesrc /usr/local/bin/node /usr/local/bin/node
COPY --from=nodesrc /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && npm install -g --prefix /usr/local vercel \
    && npm cache clean --force && rm -rf /root/.npm \
    && node --version && npm --version && vercel --version
ENV NPM_CONFIG_PREFIX=/work/tools/npm-global NPM_CONFIG_UPDATE_NOTIFIER=false
USER 65534:65534

FROM stage3 AS stage4
USER root
RUN apt-get update && apt-get install -y --no-install-recommends git gnupg \
    && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*
COPY gh-wrapper.sh /usr/local/bin/gh
COPY vercel-wrapper.sh /usr/local/bin/vercel-scoped
# git asks gh (the wrapper) for GitHub credentials, so the scoped PAT is the only credential git can ever use
RUN chmod 755 /usr/local/bin/gh /usr/local/bin/vercel-scoped \
    && git config --system credential.https://github.com.helper '' \
    && git config --system --add credential.https://github.com.helper '!/usr/local/bin/gh auth git-credential' \
    && git config --system init.defaultBranch main \
    && git config --system safe.directory '*'
ENV GH_CONFIG_DIR=/work/.config/gh GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1
USER 65534:65534
