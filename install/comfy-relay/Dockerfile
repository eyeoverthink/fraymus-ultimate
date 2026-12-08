# Fraymus Ultimate (agent tools, stage 3): fraymus_comfy_relay, a reverse tunnel to Windows-loopback ComfyUI.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY relay.py windows_agent.py ./
COPY tests/ tests/
USER 65534:65534
EXPOSE 8188 9188
CMD ["python", "relay.py"]
