# fraymus-supply

Five self-hosted tools for Fraymus Ultimate, run as one compose stack on a dedicated `fraymus-supply` bridge
network. They show up in Fraymus Core's **Supply Depot** (section "Fraymus Supply") and in the **Fraymus Suite**
row on the Command Center, with live status (read-only, by container name) and links built from the host you
opened Fraymus on (`http://<that host>:<port>`), so the same setup works on fraymus-home, localhost or any host.

| Service | Container | URL | First login |
|---|---|---|---|
| Gitea | fraymus-gitea | http://HOST:3000 (SSH 2222) | Create admin on first visit, then set GITEA_DISABLE_REGISTRATION=true |
| Code-Server | fraymus-code-server | http://HOST:8443 | CODE_SERVER_PASSWORD from .env |
| Uptime Kuma | fraymus-uptime-kuma | http://HOST:3001 | Create admin on first visit |
| FileBrowser | fraymus-filebrowser | http://HOST:8086 | admin + the generated password in `docker logs fraymus-filebrowser`; change it |
| Excalidraw | fraymus-excalidraw | http://HOST:8087 | None (fully local) |

Ports avoid Fraymus Ultimate's own (8085 admin, 8090, 8100, 8200, 8310, 84xx Supply Depot catalog).

## Start
```bash
cd fraymus-supply
./prep.sh                 # data folders, FileBrowser db/settings files, mode-600 .env with a generated password
docker compose up -d
docker compose ps         # all five Up
sudo ./isolate.sh         # Linux: fence fraymus_agent (Maestro sandbox) off from these containers
```
Edit `.env` (never committed) for SUPPLY_HOST, the Code-Server password, and the folders Code-Server/FileBrowser
use. Uptime Kuma's Docker-socket monitoring is opt-in: `docker compose -f docker-compose.yml -f compose.docker-socket.yml up -d`.

## Isolation
- Only the `fraymus-supply` network; never `fraymus_agent` or `project-nomad_default`.
- `isolate.sh` adds a DOCKER-USER rule (comment `fraymus-supply`) dropping new connections from the
  fraymus_agent subnet to the fraymus-supply subnet, which also covers the published ports. Re-run it after
  recreating either network (fraymus-home runs it from its fraymus-agent-net timer).
- `.env`, `data/` and `workspace/` are gitignored.
