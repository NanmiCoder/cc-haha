#!/usr/bin/env bash
set -euo pipefail

# Allow mounting host bind directories (e.g., ./workspace) without EACCES when
# the container starts as root, then immediately drop privileges to UID/GID
# PUID/PGID (default 10001:10001, matching user `cchaha`).
if [ "$(id -u)" -eq 0 ]; then
  TARGET_UID="${PUID:-10001}"
  TARGET_GID="${PGID:-10001}"

  if [ "${TARGET_GID}" != "$(id -g cchaha)" ]; then
    groupmod -o -g "${TARGET_GID}" cchaha 2>/dev/null || true
  fi
  if [ "${TARGET_UID}" != "$(id -u cchaha)" ]; then
    usermod -o -u "${TARGET_UID}" cchaha 2>/dev/null || true
  fi

  mkdir -p /home/cchaha/.claude /workspace
  chown -R "${TARGET_UID}:${TARGET_GID}" /home/cchaha/.claude 2>/dev/null || true
  # Only chown /workspace when it is owned by root (e.g. freshly created
  # anonymous dir/volume) so we never steal ownership of an existing host bind
  # mount owned by another UID (such as host UID 1000).
  if ! gosu "${TARGET_UID}:${TARGET_GID}" test -w /workspace; then
    WS_UID="$(stat -c '%u' /workspace 2>/dev/null || echo '')"
    if [ "${WS_UID}" = "0" ]; then
      chown "${TARGET_UID}:${TARGET_GID}" /workspace 2>/dev/null || true
    else
      echo "[entrypoint] Warning: /workspace is owned by UID ${WS_UID:-unknown} and not writable by PUID=${TARGET_UID}. Set PUID=${WS_UID:-1000} PGID=$(stat -c '%g' /workspace 2>/dev/null || echo 1000) in your environment." >&2
    fi
  fi

  exec gosu "${TARGET_UID}:${TARGET_GID}" "$@"
fi

exec "$@"
