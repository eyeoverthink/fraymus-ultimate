#!/bin/bash

# Project NOMAD Update Sidecar - Polls for update requests and executes them

SHARED_DIR="/shared"
REQUEST_FILE="${SHARED_DIR}/update-request"
STATUS_FILE="${SHARED_DIR}/update-status"
LOG_FILE="${SHARED_DIR}/update-log"
COMPOSE_FILE="/opt/project-nomad/compose.yml"
COMPOSE_PROJECT_NAME="project-nomad"

# Optional compose overlay files (opt-in; empty = stock behaviour, unchanged). Used by installs that run
# compose.agent-tools.yml next to compose.yml, so an in-app update recreates admin WITH the overlay.
# Colon-separated absolute paths, from NOMAD_EXTRA_COMPOSE_FILES (container env or /opt/project-nomad/.env), else the
# extra entries of COMPOSE_FILE in that .env. The files must be readable inside this container (see README.md here).
EXTRA_COMPOSE_FILES=()
COMPOSE_ARGS=(-p "$COMPOSE_PROJECT_NAME" -f "$COMPOSE_FILE")

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "$LOG_FILE"
}

write_status() {
    local stage="$1"
    local progress="$2"
    local message="$3"
    
    cat > "$STATUS_FILE" <<EOF
{
  "stage": "$stage",
  "progress": $progress,
  "message": "$message",
  "timestamp": "$(date -Iseconds)"
}
EOF
}

# Value of NAME in a KEY=VALUE env file; read as text, never sourced.
read_env_var() {
    local name="$1" file="$2"
    [ -r "$file" ] || return 0
    grep -E "^[[:space:]]*(export[[:space:]]+)?${name}=" "$file" | tail -n 1 \
        | sed -E "s/^[^=]*=//; s/^[[:space:]]+//; s/[[:space:]]+\$//; s/^\"(.*)\"\$/\1/; s/^'(.*)'\$/\1/"
}

# Fills EXTRA_COMPOSE_FILES / COMPOSE_ARGS. With nothing configured both keep the stock values.
resolve_extra_compose_files() {
    local env_file raw entry compose_dir
    compose_dir="$(dirname "$COMPOSE_FILE")"
    env_file="$compose_dir/.env"
    EXTRA_COMPOSE_FILES=()
    COMPOSE_ARGS=(-p "$COMPOSE_PROJECT_NAME" -f "$COMPOSE_FILE")

    raw="${NOMAD_EXTRA_COMPOSE_FILES:-}"
    [ -z "$raw" ] && raw="$(read_env_var NOMAD_EXTRA_COMPOSE_FILES "$env_file")"
    if [ -z "$raw" ]; then
        # Stopgap form: COMPOSE_FILE=/opt/project-nomad/compose.yml:/root/nomad-uncage/compose.agent-tools.yml in .env
        raw="$(read_env_var COMPOSE_FILE "$env_file")"
    fi
    [ -z "$raw" ] && return 0

    local IFS=':'
    for entry in $raw; do
        [ -z "$entry" ] && continue
        case "$entry" in /*) ;; *) entry="$compose_dir/$entry" ;; esac
        [ "$entry" = "$COMPOSE_FILE" ] && continue
        EXTRA_COMPOSE_FILES+=("$entry")
        COMPOSE_ARGS+=(-f "$entry")
    done
}

# Overlay configured: every file must be readable here and the merged config must load, before anything is changed.
preflight_overlay() {
    local f
    for f in "${EXTRA_COMPOSE_FILES[@]}"; do
        if [ ! -r "$f" ]; then
            log "ERROR: compose overlay '$f' is not readable inside the updater container (mount it, see install/sidecar-updater/README.md)"
            return 1
        fi
    done
    if ! docker compose "${COMPOSE_ARGS[@]}" config -q >> "$LOG_FILE" 2>&1; then
        log "ERROR: compose.yml plus the overlay does not load (a file the overlay references may not be mounted here)"
        return 1
    fi
}

# The overlay may pin the admin image to a local name (pull_policy: never). After the release image is pulled under
# its ghcr tag, give it that local name so the recreate runs the new release.
retag_overlay_image() {
    local base_ref overlay_ref
    base_ref=$(docker compose -p "$COMPOSE_PROJECT_NAME" -f "$COMPOSE_FILE" config --format json 2>/dev/null | jq -r '.services.admin.image // empty')
    overlay_ref=$(docker compose "${COMPOSE_ARGS[@]}" config --format json 2>/dev/null | jq -r '.services.admin.image // empty')
    if [ -z "$base_ref" ] || [ -z "$overlay_ref" ] || [ "$base_ref" = "$overlay_ref" ]; then return 0; fi
    log "Overlay pins the admin image to '$overlay_ref'; tagging $base_ref as that name..."
    docker tag "$base_ref" "$overlay_ref" >> "$LOG_FILE" 2>&1
}

perform_update() {
    local target_tag="$1"

    log "Update request received - starting system update (target tag: ${target_tag})"

    # Clear old logs
    > "$LOG_FILE"

    # Stage 1: Starting
    write_status "starting" 0 "System update initiated"
    log "System update initiated"
    sleep 1

    resolve_extra_compose_files
    if [ ${#EXTRA_COMPOSE_FILES[@]} -gt 0 ]; then
        log "Compose overlay in use: ${EXTRA_COMPOSE_FILES[*]}"
        if ! preflight_overlay; then
            write_status "error" 0 "Compose overlay not usable - nothing was changed, check logs"
            return 1
        fi
    fi

    # Apply target image tag to compose.yml before pulling
    log "Applying image tag '${target_tag}' to compose.yml..."
    if sed -i "s|\(image: ghcr\.io/eyeoverthink/fraymus-ultimate\):.*|\1:${target_tag}|" "$COMPOSE_FILE" 2>> "$LOG_FILE"; then
        log "Successfully updated compose.yml admin image tag to '${target_tag}'"
    else
        log "ERROR: Failed to update compose.yml image tag"
        write_status "error" 0 "Failed to update compose.yml image tag - check logs"
        return 1
    fi

    # Stage 2: Pulling images
    write_status "pulling" 20 "Pulling latest Docker images..."
    log "Pulling latest Docker images..."

    # Snapshot the images backing our managed repos before the pull supersedes
    # them, so the post-update cleanup can drop only NOMAD's own dangling layers.
    PRE_UPDATE_IMAGE_IDS=$(snapshot_managed_image_ids)

    if docker compose -p "$COMPOSE_PROJECT_NAME" -f "$COMPOSE_FILE" pull >> "$LOG_FILE" 2>&1; then
        log "Successfully pulled latest images"
        write_status "pulled" 60 "Images pulled successfully"
        if [ ${#EXTRA_COMPOSE_FILES[@]} -gt 0 ] && ! retag_overlay_image; then
            log "ERROR: Failed to tag the pulled image for the compose overlay"
            write_status "error" 0 "Failed to tag the image for the compose overlay - check logs"
            return 1
        fi
    else
        log "ERROR: Failed to pull images"
        write_status "error" 0 "Failed to pull Docker images - check logs"
        return 1
    fi
    
    sleep 2
    
    # Stage 3: Recreating containers individually (excluding updater)
    write_status "recreating" 65 "Recreating containers individually..."
    log "Recreating containers individually (excluding updater)..."
    
    # List of services to update (excluding updater)
    SERVICES_TO_UPDATE="admin mysql redis dozzle"
    
    local current_progress=65
    local progress_per_service=8  # (95 - 65) / 4 services ≈ 8% per service
    
    for service in $SERVICES_TO_UPDATE; do
        log "Updating service: $service"
        write_status "recreating" $current_progress "Recreating $service..."
        
        # Stop the service
        log "  Stopping $service..."
        docker compose "${COMPOSE_ARGS[@]}" stop "$service" >> "$LOG_FILE" 2>&1 || log "  WARNING: Failed to stop $service"
        
        # Remove the container
        log "  Removing old $service container..."
        docker compose "${COMPOSE_ARGS[@]}" rm -f "$service" >> "$LOG_FILE" 2>&1 || log "  WARNING: Failed to remove $service"
        
        # Recreate and start with new image
        log "  Starting new $service container..."
        if docker compose "${COMPOSE_ARGS[@]}" up -d --no-deps "$service" >> "$LOG_FILE" 2>&1; then
            log "  ✓ Successfully recreated $service"
        else
            log "  ERROR: Failed to recreate $service"
            write_status "error" $current_progress "Failed to recreate $service - check logs"
            return 1
        fi
        
        current_progress=$((current_progress + progress_per_service))
    done
    
    log "Successfully recreated all containers"

    # Stage 4: Reclaim disk from superseded images (best-effort; never fails the update)
    prune_old_images

    write_status "complete" 100 "System update completed successfully"
    log "System update completed successfully"

    return 0
}

# Record the full image IDs currently backing our compose-managed repositories
# BEFORE we pull. After the pull, the old digests of moving tags (e.g. :latest)
# become dangling <none> images; knowing their IDs lets the cleanup target only
# NOMAD's own images and leave every other app's dangling images on this shared
# host's Docker daemon alone. --no-trunc so IDs match `docker images` output later.
snapshot_managed_image_ids() {
    local managed_repos
    managed_repos=$(docker compose -p "$COMPOSE_PROJECT_NAME" -f "$COMPOSE_FILE" config --images 2>/dev/null \
        | sed 's/[:@].*$//' | sort -u)
    [ -z "$managed_repos" ] && return 0
    docker images --no-trunc --format '{{.Repository}} {{.ID}}' | while IFS=' ' read -r repo id; do
        echo "$managed_repos" | grep -qxF "$repo" && echo "$id"
    done | sort -u
}

# Reclaim disk left behind by updates. Every update pulls new image versions but
# never removed the old ones, so /var/lib/containerd grows unbounded across
# releases (observed 50+ GB of orphaned layers on long-running installs; issue
# #858). This runs only after a confirmed-successful recreate.
#
# Deliberately conservative for an offline-first appliance: we do NOT run
# `docker system/image prune -a`, which would delete images for installed-but-
# stopped Supply Depot / curated services and force a re-pull that fails with no
# internet. Instead we (1) drop dangling layers and (2) remove only superseded
# tags of the core services this updater manages (the images in compose.yml),
# keeping the refs now in use. Optional/offline images are never touched.
prune_old_images() {
    write_status "pruning" 97 "Reclaiming disk from old images..."
    log "Pruning superseded Docker images to reclaim disk space..."

    # 1. Drop the prior image layers this update left dangling — but ONLY ours.
    #    We snapshotted the managed repos' image IDs before pulling; any of those
    #    IDs now untagged (<none>) is a superseded NOMAD image, safe to remove.
    #    We deliberately do NOT run `docker image prune`, which would also delete
    #    unrelated dangling images from other apps sharing this host's daemon.
    if [ -n "$PRE_UPDATE_IMAGE_IDS" ]; then
        local dangling_now
        dangling_now=$(docker images --no-trunc --filter 'dangling=true' --quiet | sort -u)
        while read -r id; do
            [ -z "$id" ] && continue
            echo "$dangling_now" | grep -qxF "$id" || continue   # keep unless now dangling
            log "  Removing superseded dangling layer: $id"
            # No -f: docker refuses if a container still references it, so
            # anything unexpectedly in use is safely skipped.
            docker rmi "$id" >> "$LOG_FILE" 2>&1 || log "  Skipped $id (still in use or removal failed)"
        done <<< "$PRE_UPDATE_IMAGE_IDS"
    else
        log "  No pre-update image snapshot available; skipping dangling cleanup"
    fi

    # 2. Superseded tags of compose-managed repositories only.
    local in_use_raw in_use managed_repos
    in_use_raw=$(docker compose -p "$COMPOSE_PROJECT_NAME" -f "$COMPOSE_FILE" config --images 2>/dev/null)
    # `compose config --images` emits an untagged repo as a bare name, but
    # `docker images` always reports `repo:tag`. Normalise bare refs to `:latest`
    # so the in-use check below matches (otherwise the current image, e.g. the
    # updater's own, looks superseded). Digest refs are left as-is.
    in_use=$(echo "$in_use_raw" | while read -r r; do
        [ -z "$r" ] && continue
        case "${r##*/}" in
            *:*|*@*) echo "$r" ;;
            *) echo "$r:latest" ;;
        esac
    done | sort -u)
    if [ -z "$in_use" ]; then
        log "  Could not resolve in-use images from compose; skipped targeted cleanup"
        log "Image cleanup complete"
        return 0
    fi

    # Repositories we manage = the in-use refs with the tag/digest stripped off.
    managed_repos=$(echo "$in_use" | sed 's/[:@].*$//' | sort -u)

    while IFS=' ' read -r _img_id img_ref; do
        [ -z "$img_ref" ] && continue
        local repo="${img_ref%%:*}"
        # Only touch repositories this updater manages.
        echo "$managed_repos" | grep -qxF "$repo" || continue
        # Keep any ref that is still in use by the current stack.
        echo "$in_use" | grep -qxF "$img_ref" && continue
        log "  Removing superseded image: $img_ref"
        # No -f: docker refuses to remove an image still referenced by a
        # container, which keeps us safe against removing anything in use.
        docker rmi "$img_ref" >> "$LOG_FILE" 2>&1 || log "  Skipped $img_ref (still in use or removal failed)"
    done < <(docker images --format '{{.ID}} {{.Repository}}:{{.Tag}}' | grep -v '<none>')

    log "Image cleanup complete"
}

cleanup() {
    log "Update sidecar shutting down"
    exit 0
}

main() {
trap cleanup SIGTERM SIGINT

# Main watch loop
log "Update sidecar started - watching for update requests"
write_status "idle" 0 "Ready for update requests"

while true; do
    # Check if an update request file exists
    if [ -f "$REQUEST_FILE" ]; then
        log "Found update request file"
        
        # Read request details
        REQUEST_DATA=$(cat "$REQUEST_FILE" 2>/dev/null || echo "{}")
        log "Request data: $REQUEST_DATA"

        # Extract target tag from request (defaults to "latest" if not provided)
        TARGET_TAG=$(echo "$REQUEST_DATA" | jq -r '.target_tag // "latest"')
        log "Target image tag: ${TARGET_TAG}"

        # Remove the request file to prevent re-processing
        rm -f "$REQUEST_FILE"

        if perform_update "$TARGET_TAG"; then
            log "Update completed successfully"
        else
            log "Update failed - see logs for details"
        fi
        
        sleep 5
        write_status "idle" 0 "Ready for update requests"
    fi
    
    # Sleep before next check (1 second polling)
    sleep 1
done
}

# Sourced by install/tests/update_watcher_test.sh without starting the loop.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    main
fi
