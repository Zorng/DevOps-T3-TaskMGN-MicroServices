#!/usr/bin/env bash
# Deploy one service from an immutable, already-tested image (issue #33).
#
# Run from the repository root on the machine that runs the stack:
#   bash infra/scripts/deploy.sh deploy <service> <image@sha256:digest>
#   bash infra/scripts/deploy.sh config init
#   bash infra/scripts/deploy.sh latest <service|all>
#   bash infra/scripts/deploy.sh rollback <service>
#   bash infra/scripts/deploy.sh start      # start/refresh everything from the recorded images
#   bash infra/scripts/deploy.sh status     # show what each service is running
#
# Services: gateway | identity-workspace | task | notification
#
# Only images referenced by digest are accepted, so what runs is exactly what was
# tested. Only the named service is replaced; the others, the databases and the
# broker are not touched. After the swap the service must pass its health check;
# if it does not, the previous image is restored automatically and the script
# exits non-zero. The recorded versions are kept in infra/.deploy/ (ignored by Git).
#
# Database migrations are NOT rolled back. Identity's migration job runs before
# Identity is replaced, and Task migrates itself on start. A rollback only returns
# to the previous image, so it is safe only while the old image works with the
# migrated schema (see "Deploying a tested image" in infra/README.md).
# Notification's migration job also runs before Notification is replaced.
#
# Latest-image config is stored in infra/.deploy/registry.env (ignored by Git).
# It points at the mutable tag used to discover a release; the resolved digest is
# still what gets pulled, health-checked and recorded. Works with Bash 3.2.
set -u -o pipefail

SCRIPT_PATH="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
cd "$(dirname "$0")/../.." || exit 2

STATE_DIR=${DEPLOY_STATE_DIR:-infra/.deploy}
PINS="$STATE_DIR/images.env"
HISTORY="$STATE_DIR/history.log"
REGISTRY_CONFIG="$STATE_DIR/registry.env"
ENV_FILE=infra/.env
HEALTH_TIMEOUT=${HEALTH_TIMEOUT:-120}
LOCK="$STATE_DIR/lock"

usage() {
  sed -n '2,/^set -u/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
}

die() { echo "ERROR: $*" >&2; exit 2; }
say() { echo "$*"; }

case "${1:-}" in -h | --help | help | "") usage; exit 0 ;; esac

if [ ! -f "$ENV_FILE" ]; then
  die "infra/.env is missing. Run: python3 infra/scripts/setup_env.py"
fi

if [ -z "${GATEWAY_HTTP_PORT:-}" ]; then
  GATEWAY_HTTP_PORT=$(sed -n 's/^GATEWAY_HTTP_PORT=//p' "$ENV_FILE" | tail -n 1)
fi
GATEWAY="http://127.0.0.1:${GATEWAY_HTTP_PORT:-8080}"

mkdir -p "$STATE_DIR" || die "cannot create $STATE_DIR"
[ -f "$PINS" ] || : > "$PINS"

# docker compose with the secrets file first and the recorded image versions after it.
compose() { docker compose -f infra/compose.yaml --env-file "$ENV_FILE" --env-file "$PINS" "$@"; }

# --- Recorded versions ----------------------------------------------------------
get_pin() { sed -n "s/^$1=//p" "$PINS" | tail -n 1; }
set_pin() { # key value
  local tmp="$PINS.tmp"
  { grep -v "^$1=" "$PINS" || true; echo "$1=$2"; } > "$tmp" && mv "$tmp" "$PINS"
}
log_event() { # service from to result
  printf '%s service=%s from=%s to=%s result=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$3" "$4" >> "$HISTORY"
}

# --- Per-service settings -------------------------------------------------------
# Sets VAR (the compose variable holding the image), DEFAULT (the local build tag),
# TARGETS (containers replaced) and MIGRATE (a job run first, if any).
service_config() {
  MIGRATE=""
  case "$1" in
    gateway)
      VAR=GATEWAY_IMAGE; DEFAULT=taskmgn/gateway:local; TARGETS="gateway" ;;
    identity-workspace)
      VAR=IDENTITY_IMAGE; DEFAULT=taskmgn/identity-workspace:local
      TARGETS="identity-workspace identity-outbox"; MIGRATE=identity-migrate ;;
    task)
      VAR=TASK_IMAGE; DEFAULT=taskmgn/task:local; TARGETS="task" ;;
    notification)
      VAR=NOTIFICATION_IMAGE; DEFAULT=taskmgn/notification:local
      TARGETS="notification"; MIGRATE=notification-migrate ;;
    *) die "unknown service '$1' (use gateway, identity-workspace, task or notification)" ;;
  esac
}

write_registry_config() { # namespace tag
  local namespace=$1 tag=$2
  umask 077
  {
    printf 'IMAGE_NAMESPACE=%s\n' "$namespace"
    printf 'IMAGE_TAG=%s\n' "$tag"
  } > "$REGISTRY_CONFIG" || die "could not write $REGISTRY_CONFIG"
}

load_registry_config() {
  [ -f "$REGISTRY_CONFIG" ] || die "registry config is missing. Run: bash infra/scripts/deploy.sh config init"
  IMAGE_NAMESPACE=$(sed -n 's/^IMAGE_NAMESPACE=//p' "$REGISTRY_CONFIG" | tail -n 1)
  IMAGE_TAG=$(sed -n 's/^IMAGE_TAG=//p' "$REGISTRY_CONFIG" | tail -n 1)
  [[ "$IMAGE_NAMESPACE" =~ ^ghcr\.io/[a-z0-9][a-z0-9-]*/[a-z0-9][a-z0-9._-]*$ ]] \
    || die "invalid IMAGE_NAMESPACE in $REGISTRY_CONFIG (expected ghcr.io/owner/repository)"
  [[ "$IMAGE_TAG" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] \
    || die "invalid IMAGE_TAG in $REGISTRY_CONFIG"
}

cmd_config() {
  local action=${1:-} remote repository owner name tag
  case "$action" in
    init)
      [ ! -f "$REGISTRY_CONFIG" ] || die "config already exists at $REGISTRY_CONFIG; edit it or use 'config show'"
      remote=$(git remote get-url origin 2>/dev/null) || die "could not read the origin Git remote"
      case "$remote" in
        https://github.com/*) repository=${remote#https://github.com/} ;;
        git@github.com:*) repository=${remote#git@github.com:} ;;
        ssh://git@github.com/*) repository=${remote#ssh://git@github.com/} ;;
        *) die "origin must be a GitHub HTTPS or SSH URL to infer the GHCR namespace" ;;
      esac
      repository=${repository%.git}
      owner=${repository%%/*}
      name=${repository#*/}
      [ -n "$owner" ] && [ -n "$name" ] && [ "$name" != "$repository" ] \
        || die "origin URL must include a GitHub owner and repository"
      case "$name" in */*) die "origin URL must identify one repository, not a nested path" ;; esac
      repository=$(printf '%s' "$repository" | tr '[:upper:]' '[:lower:]')
      write_registry_config "ghcr.io/$repository" main
      say "Saved GHCR namespace and lookup tag to $REGISTRY_CONFIG"
      say "  namespace: ghcr.io/$repository"
      say "  tag:       main"
      ;;
    show)
      load_registry_config
      say "GHCR namespace: $IMAGE_NAMESPACE"
      say "Lookup tag:     $IMAGE_TAG"
      ;;
    tag)
      tag=${2:-}
      [[ "$tag" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "usage: deploy.sh config tag <tag>"
      load_registry_config
      write_registry_config "$IMAGE_NAMESPACE" "$tag"
      say "Lookup tag saved as '$tag' in $REGISTRY_CONFIG"
      ;;
    *) die "usage: deploy.sh config {init|show|tag <tag>}" ;;
  esac
}

resolve_latest_image() { # service -> immutable image reference on stdout
  local service=$1 tagged_image inspection digest
  service_config "$service"
  tagged_image="$IMAGE_NAMESPACE/$service:$IMAGE_TAG"
  if ! inspection=$(docker buildx imagetools inspect "$tagged_image" 2>/dev/null); then
    die "could not inspect $tagged_image; check GHCR login and confirm the image tag exists"
  fi
  digest=$(printf '%s\n' "$inspection" | awk '$1 == "Digest:" { print $2; exit }')
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] \
    || die "registry did not return a valid manifest digest for $tagged_image"
  printf '%s/%s@%s\n' "$IMAGE_NAMESPACE" "$service" "$digest"
}

# --- Health ---------------------------------------------------------------------
PROBE='import sys, urllib.request, urllib.error
try:
    print(urllib.request.urlopen(sys.argv[1], timeout=5).status)
except urllib.error.HTTPError as error:
    print(error.code)
except Exception:
    print(0)'
inside_code() { # url, requested from inside Identity's container (private network)
  local code
  code=$(compose exec -T identity-workspace python -c "$PROBE" "$1" 2>/dev/null | tr -d '\r\n ')
  echo "${code:-0}"
}
gateway_code() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$GATEWAY$1" || true; }

health_ok() { # service
  case "$1" in
    gateway)
      # The gateway answers, and it still reaches Identity (no login -> 401).
      [ "$(gateway_code /healthz)" = 200 ] && [ "$(gateway_code /api/v1/me)" = 401 ] ;;
    identity-workspace)
      [ "$(inside_code http://127.0.0.1:8000/health/ready)" = 200 ] ;;
    task)
      [ "$(inside_code http://task:8001/health/ready)" = 200 ] ;;
    notification)
      [ "$(inside_code http://notification:8002/health/ready)" = 200 ] ;;
  esac
}

wait_healthy() { # service
  local waited=0
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    if health_ok "$1"; then return 0; fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

service_containers_match() { # service expected-image; all target containers must be running on the image
  local service=$1 expected_image=$2 target container status running_image
  service_config "$service"
  for target in $TARGETS; do
    container=$(compose ps -q "$target" 2>/dev/null | head -n 1)
    [ -n "$container" ] || return 1
    status=$(docker inspect --format '{{.State.Status}}' "$container" 2>/dev/null || true)
    running_image=$(docker inspect --format '{{.Config.Image}}' "$container" 2>/dev/null || true)
    [ "$status" = running ] && [ "$running_image" = "$expected_image" ] || return 1
  done
  return 0
}

# --- Apply an image to one service ---------------------------------------------
apply_image() { # service image
  service_config "$1"
  export "$VAR=$2"
  if [ -n "$MIGRATE" ]; then
    say "  running $MIGRATE (database migrations) before replacing $1"
    compose run --rm --no-deps -T "$MIGRATE" || return 1
  fi
  # shellcheck disable=SC2086
  compose up -d --no-build --no-deps --wait "--wait-timeout=$HEALTH_TIMEOUT" $TARGETS || return 1
  wait_healthy "$1"
}

take_lock() {
  mkdir "$LOCK" 2>/dev/null || die "another deployment is running (remove $LOCK if it is stale)"
  trap 'rmdir "$LOCK" 2>/dev/null' EXIT
}

# --- Commands -------------------------------------------------------------------
cmd_deploy() { # service image
  local service=$1 image=${2:-} current previous_ref
  [ -n "$service" ] && [ -n "$image" ] || die "usage: deploy.sh deploy <service> <image@sha256:digest>"
  service_config "$service"
  local digest_pattern='^[^@[:space:]]+@sha256:[0-9a-f]{64}$'
  if ! [[ $image =~ $digest_pattern ]]; then
    die "'$image' is not an immutable reference. Use <image>@sha256:<64 hex digits>, not a tag."
  fi
  take_lock

  current=$(get_pin "$VAR")
  previous_ref=${current:-$DEFAULT}
  if [ "$current" = "$image" ] && service_containers_match "$service" "$image"; then
    say "$service already runs this image; checking health only."
    wait_healthy "$service" && { say "OK: $service is healthy."; return 0; }
    die "$service runs the recorded image but is not healthy"
  fi

  say "Deploying $service"
  say "  from: $previous_ref"
  say "  to:   $image"
  if ! docker pull "$image" >/dev/null; then
    log_event "$service" "$previous_ref" "$image" "pull-failed"
    die "could not pull $image; nothing was changed"
  fi

  if apply_image "$service" "$image"; then
    set_pin "${VAR}_PREVIOUS" "$previous_ref"
    set_pin "$VAR" "$image"
    log_event "$service" "$previous_ref" "$image" "deployed"
    say "OK: $service is healthy on the new image."
    return 0
  fi

  echo "FAILED: $service could not be deployed (migration, start or health check). Restoring $previous_ref" >&2
  if apply_image "$service" "$previous_ref"; then
    log_event "$service" "$previous_ref" "$image" "rolled-back"
    echo "Rolled back: $service is healthy again on the previous image. Recorded version unchanged." >&2
    return 1
  fi
  log_event "$service" "$previous_ref" "$image" "rollback-failed"
  echo "ERROR: the rollback of $service also failed. Manual recovery is needed:" >&2
  echo "  docker compose -f infra/compose.yaml logs $service" >&2
  return 2
}

cmd_rollback() { # service
  local service=${1:-} current previous
  [ -n "$service" ] || die "usage: deploy.sh rollback <service>"
  service_config "$service"
  take_lock
  current=$(get_pin "$VAR")
  previous=$(get_pin "${VAR}_PREVIOUS")
  [ -n "$previous" ] || die "no previous version is recorded for $service"
  say "Rolling $service back to $previous"
  if apply_image "$service" "$previous"; then
    set_pin "${VAR}_PREVIOUS" "${current:-$DEFAULT}"
    set_pin "$VAR" "$previous"
    log_event "$service" "${current:-$DEFAULT}" "$previous" "rollback"
    say "OK: $service is healthy on the previous image."
    return 0
  fi
  log_event "$service" "${current:-$DEFAULT}" "$previous" "rollback-failed"
  die "rollback of $service failed; see: docker compose -f infra/compose.yaml logs $service"
}

cmd_latest() { # service|all
  local requested service image index
  local -a services images
  requested=${1:-}
  [ -n "$requested" ] || die "usage: deploy.sh latest <gateway|identity-workspace|task|notification|all>"
  load_registry_config

  if [ "$requested" = all ]; then
    # Resolve every reference before changing any service. This catches missing
    # tags up front and keeps the rollout tied to the same configured lookup tag.
    services=(identity-workspace task notification gateway)
  else
    service_config "$requested"
    services=("$requested")
  fi

  images=()
  for service in "${services[@]}"; do
    image=$(resolve_latest_image "$service")
    images+=("$image")
    say "$service -> $image"
  done

  if [ "$requested" = all ]; then
    # These stateful and messaging containers are not published application
    # images. Start them first so first-time migrations can resolve their
    # Compose DNS names. `up` is non-destructive and keeps named volumes.
    say "Starting databases and message broker"
    compose up -d --no-build --wait "--wait-timeout=$HEALTH_TIMEOUT" \
      identity-db task-db notification-db broker \
      || die "could not start databases and broker; inspect docker compose logs"
    say "Initializing broker topology"
    compose run --rm --no-deps broker-init \
      || die "broker initialization failed; inspect docker compose logs broker-init"
  fi
  # Each digest deployment gets its own lock scope and existing rollback path.
  for index in "${!services[@]}"; do
    bash "$SCRIPT_PATH" deploy "${services[$index]}" "${images[$index]}" || return $?
  done
}

cmd_start() {
  take_lock
  say "Starting the stack from the recorded images (no build)"
  compose up -d --no-build --wait
}

cmd_status() {
  local service ref previous running
  for service in gateway identity-workspace task notification; do
    service_config "$service"
    ref=$(get_pin "$VAR"); previous=$(get_pin "${VAR}_PREVIOUS")
    running=$(docker inspect --format '{{.Config.Image}}' "$(compose ps -q "${TARGETS%% *}" 2>/dev/null | head -n 1)" 2>/dev/null || true)
    printf '%-20s recorded: %s\n' "$service" "${ref:-(none, local build)}"
    printf '%-20s previous: %s\n' "" "${previous:-(none)}"
    printf '%-20s running:  %s\n' "" "${running:-(not running)}"
  done
  if [ -s "$HISTORY" ]; then
    echo; echo "Last deployments ($HISTORY):"; tail -n 5 "$HISTORY"
  fi
}

case "${1:-}" in
  deploy) shift; cmd_deploy "${1:-}" "${2:-}" ;;
  config) shift; cmd_config "$@" ;;
  latest) shift; cmd_latest "${1:-}" ;;
  rollback) shift; cmd_rollback "${1:-}" ;;
  start) cmd_start ;;
  status) cmd_status ;;
  -h | --help | help | "") usage ;;
  *) echo "Unknown command: $1" >&2; usage >&2; exit 2 ;;
esac
