# Update sidecar

`update-watcher.sh` runs in the `nomad_updater` container. When the admin writes an update request it sets the admin image
tag in `/opt/project-nomad/compose.yml`, pulls, and recreates `admin mysql redis dozzle` one at a time with
`docker compose -p project-nomad -f /opt/project-nomad/compose.yml`.

What the sidecar sees: the Docker socket, `/opt/project-nomad` (read-write) and the `nomad-update-shared` volume, nothing
else. `docker compose` reads the compose files **inside the sidecar**; only bind-mount source paths are resolved by the host
daemon.

## Keeping a compose overlay (opt-in)

By default only `compose.yml` is used, so an installation that runs `compose.agent-tools.yml` on top (workspace mount, agent
tools, Mirror token, local `fraymus-ultimate:agent-tools-skills` image with `pull_policy: never`) would lose all of that when
Update is pressed. To keep it, tell the sidecar which extra compose files to use. With nothing configured the update is
exactly what it was before.

Extra files come from, first match wins:

1. `NOMAD_EXTRA_COMPOSE_FILES` in the updater container's environment
2. `NOMAD_EXTRA_COMPOSE_FILES` in `/opt/project-nomad/.env`
3. the extra entries of `COMPOSE_FILE` in `/opt/project-nomad/.env` (the entry for `compose.yml` itself is ignored)

All are colon-separated, absolute paths preferred. The files, and any file they reference (`env_file:`), must be readable
inside the sidecar. With an overlay configured the update:

- checks first that every file is readable and the merged config loads, and **stops with an error before changing anything**
  if not (see the Update log);
- pulls with `compose.yml` only (the overlay's locally built images cannot be pulled);
- if the overlay pins the admin image to a local name, tags the pulled release image with that name;
- recreates `admin mysql redis dozzle` with `compose.yml` plus the overlay files.

### One-time setup (overlay at /root/nomad-uncage/compose.agent-tools.yml)

1. In `/root/nomad-uncage`: `git pull` (this change must be in the checkout).
2. Get the new sidecar image, either by running the *Build Sidecar Updater* workflow and pulling it, or by building it here:
   `docker build -t ghcr.io/eyeoverthink/fraymus-ultimate-sidecar-updater:latest /root/nomad-uncage/install/sidecar-updater`
3. Recreate the sidecar with the overlay (which adds the read-only mounts and `NOMAD_EXTRA_COMPOSE_FILES`):

```
cd /opt/project-nomad
docker compose -p project-nomad -f compose.yml -f /root/nomad-uncage/compose.agent-tools.yml up -d --no-deps --pull never updater
```

   (drop `--pull never` if you published the image to ghcr instead of building locally)

Without the `updater` block in the overlay, add the same to the `updater` service in `/opt/project-nomad/compose.yml`:

```
    environment:
      - NOMAD_EXTRA_COMPOSE_FILES=/root/nomad-uncage/compose.agent-tools.yml
    volumes:
      - /root/nomad-uncage:/root/nomad-uncage:ro
      - /opt/http-lab:/opt/http-lab:ro      # the overlay's httplab env_file; drop if your overlay has no env_file
```

Optional `/opt/project-nomad/.env` lines (none are needed when the overlay's `updater` block is used):

```
NOMAD_EXTRA_COMPOSE_FILES=/root/nomad-uncage/compose.agent-tools.yml
```

Run `bash install/tests/update_watcher_test.sh` to check the behaviour (no Docker needed; uses a stub).

### About COMPOSE_FILE in .env

`COMPOSE_FILE=/opt/project-nomad/compose.yml:/root/nomad-uncage/compose.agent-tools.yml` also makes plain
`docker compose` commands run from `/opt/project-nomad` use the overlay, and the sidecar honours it as above. It applies
only to commands without `-f` (the installer and updater scripts pass `-f`), and every such command fails if the overlay
file is missing, so keep the path valid. Use absolute paths, not `compose.yml`.
