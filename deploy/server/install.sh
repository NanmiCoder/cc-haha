#!/usr/bin/env bash
set -euo pipefail

# CC-Haha Standalone Server one-command installer (Ubuntu/Debian/Linux & macOS)
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash
#
# Optional environment variables:
#   CC_HAHA_INSTALL_DIR     Install location (default: $HOME/.local/share/cc-haha-server)
#   CC_HAHA_WORKSPACE_ROOT  Default remote project root (default: $HOME/projects)
#   CC_HAHA_PORT            Listen port (default: 3456)
#   CC_HAHA_HOST            Bind address (default: 0.0.0.0)
#   CC_HAHA_REPO_URL        Git repository URL override (useful for China mirrors)
#   CC_HAHA_SKIP_H5_BUILD   Set to 1 to skip building desktop/H5 static assets (faster)
#   CC_HAHA_NO_SERVICE      Set to 1 to skip systemd/launchd service registration

REPO_URL="${CC_HAHA_REPO_URL:-https://github.com/NanmiCoder/cc-haha.git}"
INSTALL_DIR="${CC_HAHA_INSTALL_DIR:-$HOME/.local/share/cc-haha-server}"
WORKSPACE_ROOT="${CC_HAHA_WORKSPACE_ROOT:-$HOME/projects}"
PORT="${CC_HAHA_PORT:-3456}"
HOST="${CC_HAHA_HOST:-0.0.0.0}"
SKIP_H5_BUILD="${CC_HAHA_SKIP_H5_BUILD:-0}"
NO_SERVICE="${CC_HAHA_NO_SERVICE:-0}"

log()  { printf '\033[1;34m[cc-haha]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[cc-haha]\033[0m %s\n' "$*"; }
err()  { printf '\033[1;31m[cc-haha]\033[0m %s\n' "$*" >&2; }

if [ "$(id -u)" -eq 0 ] && [ "${CC_HAHA_ALLOW_ROOT:-0}" != "1" ]; then
  err "Please run this installer as a normal non-root user (not root)."
  err "If you intentionally want to run as root, pass CC_HAHA_ALLOW_ROOT=1."
  exit 1
fi

OS="$(uname -s)"
ARCH="$(uname -m)"
log "Detected host: ${OS}/${ARCH} (user: $(whoami))"

ensure_linux_deps() {
  if command -v apt-get >/dev/null 2>&1; then
    local missing=()
    for bin in git rg curl python3 node unzip; do
      command -v "$bin" >/dev/null 2>&1 || missing+=("$bin")
    done
    if [ "${#missing[@]}" -gt 0 ]; then
      log "Installing missing system packages via apt: ${missing[*]}"
      local apt_pkgs=()
      for bin in "${missing[@]}"; do
        case "$bin" in
          rg) apt_pkgs+=(ripgrep) ;;
          node) apt_pkgs+=(nodejs npm) ;;
          *) apt_pkgs+=("$bin") ;;
        esac
      done
      sudo apt-get update -y
      sudo apt-get install -y ca-certificates openssh-client "${apt_pkgs[@]}"
    fi
  fi
}

ensure_bun() {
  if command -v bun >/dev/null 2>&1; then
    return 0
  fi
  if [ -x "$HOME/.bun/bin/bun" ]; then
    export PATH="$HOME/.bun/bin:$PATH"
    return 0
  fi
  log "Installing Bun runtime..."
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
  if ! command -v bun >/dev/null 2>&1; then
    err "Bun installation completed but 'bun' is not in PATH. Check ~/.bun/bin/bun."
    exit 1
  fi
}

if [ "$OS" = "Linux" ]; then
  ensure_linux_deps
fi
ensure_bun

mkdir -p "$WORKSPACE_ROOT" "$(dirname "$INSTALL_DIR")"

if [ -d "$INSTALL_DIR/.git" ]; then
  log "Updating existing installation at $INSTALL_DIR..."
  git -C "$INSTALL_DIR" pull --ff-only
else
  log "Cloning CC-Haha into $INSTALL_DIR..."
  git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
fi

log "Installing dependencies..."
(cd "$INSTALL_DIR" && bun install --frozen-lockfile)
(cd "$INSTALL_DIR/adapters" && bun install)

if [ "$SKIP_H5_BUILD" != "1" ]; then
  log "Building static H5/Desktop bundle (set CC_HAHA_SKIP_H5_BUILD=1 to skip)..."
  (cd "$INSTALL_DIR/mobile" && bun install)
  (cd "$INSTALL_DIR/desktop" && bun install && bun run build)
fi

BUN_BIN="$(command -v bun)"
APP_VERSION="$(node -e "console.log(require('$INSTALL_DIR/desktop/package.json').version)" 2>/dev/null || echo '0.9.2')"

# Install convenient user CLI shims ~/.local/bin/cc-haha-server and ~/.local/bin/claude-haha
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/cc-haha-server" <<EOF
#!/usr/bin/env bash
export APP_VERSION="${APP_VERSION}"
exec "${BUN_BIN}" --no-env-file run "${INSTALL_DIR}/bin/claude-haha" server "\$@"
EOF
chmod +x "$HOME/.local/bin/cc-haha-server"

cat > "$HOME/.local/bin/claude-haha" <<EOF
#!/usr/bin/env bash
export APP_VERSION="${APP_VERSION}"
exec "${BUN_BIN}" --no-env-file run "${INSTALL_DIR}/bin/claude-haha" "\$@"
EOF
chmod +x "$HOME/.local/bin/claude-haha"

case ":${PATH}:" in
  *":${HOME}/.local/bin:"*) ;;
  *) log "Note: add ${HOME}/.local/bin to your PATH (e.g. export PATH=\"\$HOME/.local/bin:\$PATH\") to run claude-haha / cc-haha-server directly." ;;
esac

register_systemd_service() {
  if ! command -v systemctl >/dev/null 2>&1; then
    return 1
  fi
  local user_unit_dir="$HOME/.config/systemd/user"
  mkdir -p "$user_unit_dir"
  cat > "$user_unit_dir/cc-haha-server.service" <<EOF
[Unit]
Description=CC-Haha Standalone Server
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${INSTALL_DIR}
Environment=NODE_ENV=production
Environment=APP_VERSION=${APP_VERSION}
Environment=CC_HAHA_SERVER_MODE=remote
Environment=PATH=$(dirname "$BUN_BIN"):/usr/local/bin:/usr/bin:/bin
ExecStart=${BUN_BIN} --no-env-file run ${INSTALL_DIR}/bin/claude-haha server start --host ${HOST} --port ${PORT} --workspace-root ${WORKSPACE_ROOT}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now cc-haha-server.service
  if command -v loginctl >/dev/null 2>&1; then
    loginctl enable-linger "$(whoami)" 2>/dev/null || true
  fi
  log "systemd user service enabled & started: cc-haha-server.service"
  return 0
}

register_launchd_service() {
  local plist_dir="$HOME/Library/LaunchAgents"
  local plist_path="$plist_dir/dev.cchaha.server.plist"
  mkdir -p "$plist_dir" "$HOME/Library/Logs"
  cat > "$plist_path" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>dev.cchaha.server</string>
  <key>ProgramArguments</key>
  <array>
    <string>${BUN_BIN}</string>
    <string>--no-env-file</string>
    <string>run</string>
    <string>${INSTALL_DIR}/bin/claude-haha</string>
    <string>server</string>
    <string>start</string>
    <string>--host</string>
    <string>${HOST}</string>
    <string>--port</string>
    <string>${PORT}</string>
    <string>--workspace-root</string>
    <string>${WORKSPACE_ROOT}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${INSTALL_DIR}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key>
    <string>production</string>
    <key>APP_VERSION</key>
    <string>${APP_VERSION}</string>
    <key>CC_HAHA_SERVER_MODE</key>
    <string>remote</string>
    <key>PATH</key>
    <string>$(dirname "$BUN_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${HOME}/Library/Logs/cc-haha-server.log</string>
  <key>StandardErrorPath</key>
  <string>${HOME}/Library/Logs/cc-haha-server.err.log</string>
</dict>
</plist>
EOF
  launchctl unload "$plist_path" 2>/dev/null || true
  launchctl load -w "$plist_path"
  log "launchd agent loaded: $plist_path"
  return 0
}

SERVICE_STARTED=0
if [ "$NO_SERVICE" != "1" ]; then
  if [ "$OS" = "Linux" ] && register_systemd_service; then
    SERVICE_STARTED=1
  elif [ "$OS" = "Darwin" ] && register_launchd_service; then
    SERVICE_STARTED=1
  fi
fi

# Wait briefly for health endpoint and generate a fresh one-time pairing code
if [ "$SERVICE_STARTED" -eq 1 ]; then
  for _ in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
      break
    fi
    sleep 0.5
  done

  log "Server is online! Generating a one-time pairing connect string..."
  "$HOME/.local/bin/cc-haha-server" pair --url "http://127.0.0.1:${PORT}" || true
else
  log "Installation complete. Start manually with:"
  echo "  $HOME/.local/bin/cc-haha-server start --host ${HOST} --port ${PORT} --workspace-root ${WORKSPACE_ROOT}"
fi

if [ "$OS" = "Linux" ] && command -v ufw >/dev/null 2>&1; then
  if sudo -n ufw status 2>/dev/null | grep -qi "Status: active"; then
    warn "UFW firewall is active. For LAN access, ensure port ${PORT} is allowed:"
    warn "  sudo ufw allow ${PORT}/tcp"
  fi
fi
