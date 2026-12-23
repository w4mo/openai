#!/usr/bin/env bash
# Model Ledger agent container entrypoint.
#
# 1. Installs the deploy key and pinned known_hosts (secrets, never logged) and
#    exports their PATHS as AGENT_GIT_SSH_KEY_PATH / AGENT_GIT_KNOWN_HOSTS_PATH, the
#    variables the publisher reads (src/publish/config.ts).
# 2. Clones AGENT_GIT_REMOTE into AGENT_REPO_DIR on first start; on restarts it
#    verifies the clone and fast-forwards it when that is safe.
# 3. exec's the command (the scheduler).
#
# web/ dependencies are NOT installed here: the gate runner installs them inside its
# isolated sandbox (no secrets in the environment) whenever web/package-lock.json
# differs from the last install, before running any gate.
#
# Idempotent: every step is safe to repeat after a restart or a crash.
# Without AGENT_GIT_REMOTE the agent starts with AGENT_PUBLISH_MODE=off: migrations,
# reports and the heartbeat run, no role is scheduled, nothing is spent or published.
set -euo pipefail
umask 077

log()  { printf '[entrypoint] %s\n' "$*"; }
warn() { printf '[entrypoint] WARNING: %s\n' "$*" >&2; }
die()  { printf '[entrypoint] ERROR: %s\n' "$*" >&2; exit 78; }

REPO_DIR="${AGENT_REPO_DIR:-/data/repo}"
BRANCH="${AGENT_GIT_BRANCH:-main}"
REMOTE="${AGENT_GIT_REMOTE:-}"
SSH_DIR="${HOME}/.ssh"
KEY_FILE="${SSH_DIR}/id_deploy"
KNOWN_HOSTS_FILE="${SSH_DIR}/known_hosts"

# Secrets are read from env or a file, written once, and removed from the
# environment before the agent starts so no child process inherits them.
# NEVER add `set -x` here.
SECRET_VARS=(AGENT_GIT_DEPLOY_KEY AGENT_GIT_DEPLOY_KEY_B64 AGENT_GIT_KNOWN_HOSTS AGENT_GIT_KNOWN_HOSTS_B64)

drop_secret_env() { unset "${SECRET_VARS[@]}" || true; }

# ---------------------------------------------------------------- no remote --
if [ -z "$REMOTE" ]; then
  warn "=================================================================="
  warn "AGENT_GIT_REMOTE is not set: starting with publishing OFF."
  warn "No repository is cloned, no role is scheduled and nothing is spent or published."
  warn "Set AGENT_GIT_REMOTE (plus the deploy key and known_hosts) and redeploy to enable the agent."
  warn "=================================================================="
  drop_secret_env
  export AGENT_PUBLISH_MODE=off
  mkdir -p "$REPO_DIR"
  export AGENT_REPO_DIR="$REPO_DIR"
  log "starting: $*"
  cd /app
  exec "$@"
fi

# ------------------------------------------------------------------- secrets --
is_ssh_remote() {
  [[ "$REMOTE" =~ ^ssh:// ]] || [[ "$REMOTE" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+: ]]
}

# Reads a secret from (in order) the file named by $1, base64 env $2, raw env $3.
# Prints it on stdout; prints nothing when none is set.
read_secret() {
  local file_var="$1" b64_var="$2" raw_var="$3" file b64 raw
  file="${!file_var:-}"
  b64="${!b64_var:-}"
  raw="${!raw_var:-}"
  if [ -n "$file" ] && [ -s "$file" ]; then
    cat -- "$file"
  elif [ -n "$b64" ]; then
    printf '%s' "$b64" | base64 -d
  elif [ -n "$raw" ]; then
    # Tolerate dashboards that store newlines as the two characters \n.
    if [[ "$raw" != *$'\n'* && "$raw" == *'\n'* ]]; then
      raw="${raw//\\n/$'\n'}"
    fi
    printf '%s\n' "$raw"
  fi
}

# Same quoting and options as sshCommandFor() in src/publish/publisher.ts.
quote() { printf "'%s'" "${1//\'/\'\\\'\'}"; }

mkdir -p "$SSH_DIR"
chmod 700 "$SSH_DIR"
AGENT_GIT_DEPLOY_KEY_FILE="${AGENT_GIT_DEPLOY_KEY_FILE:-/run/secrets/agent_deploy_key}"
AGENT_GIT_KNOWN_HOSTS_FILE="${AGENT_GIT_KNOWN_HOSTS_FILE:-/run/secrets/agent_known_hosts}"

GIT_SSH_CMD=""
if is_ssh_remote; then
  read_secret AGENT_GIT_DEPLOY_KEY_FILE AGENT_GIT_DEPLOY_KEY_B64 AGENT_GIT_DEPLOY_KEY > "${KEY_FILE}.new" || true
  [ -s "${KEY_FILE}.new" ] || { rm -f "${KEY_FILE}.new"; die "AGENT_GIT_REMOTE is an SSH remote but no deploy key was provided. Set AGENT_GIT_DEPLOY_KEY_B64 (base64 of the private key file) or mount a file at \$AGENT_GIT_DEPLOY_KEY_FILE."; }
  chmod 600 "${KEY_FILE}.new"
  mv -f "${KEY_FILE}.new" "$KEY_FILE"
  # Validate without printing anything: ssh-keygen -y derives the public key.
  if ! ssh-keygen -y -f "$KEY_FILE" >/dev/null 2>&1; then
    rm -f "$KEY_FILE"
    die "the deploy key is not a valid unencrypted private key (check for lost newlines or a passphrase; use AGENT_GIT_DEPLOY_KEY_B64)."
  fi

  read_secret AGENT_GIT_KNOWN_HOSTS_FILE AGENT_GIT_KNOWN_HOSTS_B64 AGENT_GIT_KNOWN_HOSTS > "${KNOWN_HOSTS_FILE}.new" || true
  [ -s "${KNOWN_HOSTS_FILE}.new" ] || { rm -f "${KNOWN_HOSTS_FILE}.new"; die "AGENT_GIT_KNOWN_HOSTS_B64 (or AGENT_GIT_KNOWN_HOSTS) is required for an SSH remote: host keys are pinned, never trusted on first use. Get them with: ssh-keyscan -t ed25519 <git-host>"; }
  chmod 600 "${KNOWN_HOSTS_FILE}.new"
  mv -f "${KNOWN_HOSTS_FILE}.new" "$KNOWN_HOSTS_FILE"

  GIT_SSH_CMD="ssh -i $(quote "$KEY_FILE") -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentityAgent=none -o UserKnownHostsFile=$(quote "$KNOWN_HOSTS_FILE") -o GlobalKnownHostsFile=/dev/null"
  export GIT_SSH_COMMAND="$GIT_SSH_CMD"
  export AGENT_GIT_SSH_KEY_PATH="$KEY_FILE"
  export AGENT_GIT_KNOWN_HOSTS_PATH="$KNOWN_HOSTS_FILE"
  log "deploy key installed (0600, tmpfs-backed), host keys pinned"
else
  log "remote is not SSH; no deploy key is used"
fi
drop_secret_env
unset AGENT_GIT_DEPLOY_KEY_FILE AGENT_GIT_KNOWN_HOSTS_FILE

# --------------------------------------------------------------------- clone --
mkdir -p "$(dirname "$REPO_DIR")" "${NPM_CONFIG_CACHE:-/data/npm-cache}"

if [ -d "$REPO_DIR/.git" ]; then
  log "using existing clone at $REPO_DIR"
  current="$(git -C "$REPO_DIR" remote get-url origin 2>/dev/null || true)"
  if [ "$current" != "$REMOTE" ]; then
    log "origin differs from AGENT_GIT_REMOTE; updating"
    git -C "$REPO_DIR" remote set-url origin "$REMOTE" 2>/dev/null || git -C "$REPO_DIR" remote add origin "$REMOTE"
  fi
else
  rm -rf "${REPO_DIR}.partial"
  log "cloning $REMOTE (branch $BRANCH) into $REPO_DIR"
  if ! git clone --quiet --branch "$BRANCH" -- "$REMOTE" "${REPO_DIR}.partial"; then
    rm -rf "${REPO_DIR}.partial"
    die "git clone failed. Check AGENT_GIT_REMOTE, AGENT_GIT_BRANCH, that the deploy key is registered on the repository (with write access if the agent must push), and that known_hosts matches the server."
  fi
  # A previous idle start may have created an empty directory here.
  rmdir "$REPO_DIR" 2>/dev/null || rm -rf "$REPO_DIR"
  mv "${REPO_DIR}.partial" "$REPO_DIR"
fi

# Repo-local config so every git invocation (also outside the publisher) uses the
# pinned key and the agent identity. The publisher sets the same values itself.
git -C "$REPO_DIR" config user.name "${AGENT_GIT_AUTHOR_NAME:-Model Ledger Agent}"
git -C "$REPO_DIR" config user.email "${AGENT_GIT_AUTHOR_EMAIL:-agent@model-ledger.invalid}"
if [ -n "$GIT_SSH_CMD" ]; then
  git -C "$REPO_DIR" config core.sshCommand "$GIT_SSH_CMD"
else
  git -C "$REPO_DIR" config --unset core.sshCommand 2>/dev/null || true
fi

if git -C "$REPO_DIR" fetch --quiet origin "$BRANCH"; then
  if [ -z "$(git -C "$REPO_DIR" status --porcelain)" ] && [ "$(git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD)" = "$BRANCH" ]; then
    git -C "$REPO_DIR" merge --ff-only --quiet "origin/$BRANCH" || warn "clone has diverged from origin/$BRANCH; the pipeline resets it before its next run"
  else
    warn "clone is dirty or not on $BRANCH; the pipeline resets it before its next run"
  fi
else
  warn "git fetch failed; continuing with the existing clone"
fi
log "repository at $(git -C "$REPO_DIR" rev-parse --short HEAD)"

# ------------------------------------------------------------------ start ----
export AGENT_REPO_DIR="$REPO_DIR"
log "starting: $*"
cd /app
exec "$@"
