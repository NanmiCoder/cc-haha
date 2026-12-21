#!/usr/bin/env bash
set -euo pipefail

# CC-Haha Standalone Server one-command installer (Ubuntu/Debian/Alibaba Cloud Linux/CentOS/Rocky & macOS)
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/NanmiCoder/cc-haha/main/deploy/server/install.sh | bash -s -- --cn --public-url https://code.example.com
#
# Options:
#   --cn                   Use China-friendly npmmirror registry for Bun runtime & npm packages (honors CC_HAHA_REPO_URL / CC_HAHA_BUN_INSTALL_URL)
#   --public-url <url>     Advertised public/domain URL for pairing connect URIs (sets CC_HAHA_PUBLIC_URL)
#   --port <port>          Listen port (default: 3456)
#   --host <host>          Bind address (default: 0.0.0.0)
#   --workspace-root <dir> Default remote workspace root
#   --install-dir <dir>    Install directory override
#   --with-browser         Install headless Chrome/Chromium + CJK fonts for remote Browser Use (default)
#   --no-browser           Skip Chrome/Chromium + CJK fonts installation (lighter footprint on small VPS)
#   --with-h5              Also build desktop/H5 static web bundle (requires Node >= 20 & >= 4GB RAM)
#   --no-service           Skip systemd / launchd service registration
#   --uninstall            Stop & remove CC-Haha Server service, shims, and app files (keeps ~/.claude & workspace)
#   -h, --help             Show this help message
#
# Optional environment variables:
#   CC_HAHA_INSTALL_DIR     Install location (default: /opt/cc-haha-server as root, ~/.local/share/cc-haha-server as user)
#   CC_HAHA_WORKSPACE_ROOT  Default remote project root (default: /home/cchaha/projects as root, ~/projects as user)
#   CC_HAHA_PORT            Listen port (default: 3456)
#   CC_HAHA_HOST            Bind address (default: 0.0.0.0)
#   CC_HAHA_PUBLIC_URL      Public/domain base URL embedded into pairing connect URIs
#   CC_HAHA_REPO_URL        Git repository URL override (useful for China mirrors)
#   CC_HAHA_BUN_INSTALL_URL Override Bun installer script URL (default: https://bun.sh/install; --cn uses npmmirror by default)
#   CC_HAHA_BUN_VERSION     Bun version to install from npmmirror when --cn is enabled (default: 1.4.3)
#   CC_HAHA_CN_MIRROR       Set to 1 to enable China registry mirror (same as --cn)
#   CC_HAHA_WITH_BROWSER    Set to 0 to skip Chrome/Chromium + CJK fonts (default: 1; same as --no-browser)
#   CC_HAHA_SKIP_H5_BUILD   Set to 0 to build desktop/H5 static assets (default: 1)
#   CC_HAHA_NO_SERVICE      Set to 1 to skip systemd/launchd service registration
#   CC_HAHA_USER            Dedicated Linux system user when run as root (default: cchaha)

REPO_URL="${CC_HAHA_REPO_URL:-https://github.com/NanmiCoder/cc-haha.git}"
BUN_INSTALL_URL_EXPLICIT=0
if [ -n "${CC_HAHA_BUN_INSTALL_URL:-}" ]; then
  BUN_INSTALL_URL_EXPLICIT=1
fi
BUN_INSTALL_URL="${CC_HAHA_BUN_INSTALL_URL:-https://bun.sh/install}"
BUN_VERSION="${CC_HAHA_BUN_VERSION:-1.4.3}"
INSTALL_DIR="${CC_HAHA_INSTALL_DIR:-}"
WORKSPACE_ROOT="${CC_HAHA_WORKSPACE_ROOT:-}"
PORT="${CC_HAHA_PORT:-3456}"
HOST="${CC_HAHA_HOST:-0.0.0.0}"
PUBLIC_URL="${CC_HAHA_PUBLIC_URL:-}"
CN_MIRROR="${CC_HAHA_CN_MIRROR:-0}"
WITH_BROWSER="${CC_HAHA_WITH_BROWSER:-1}"
SKIP_H5_BUILD="${CC_HAHA_SKIP_H5_BUILD:-1}"
NO_SERVICE="${CC_HAHA_NO_SERVICE:-0}"
RUN_USER="${CC_HAHA_USER:-cchaha}"
UNINSTALL=0

log()  { printf '\033[1;34m[cc-haha]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[cc-haha]\033[0m %s\n' "$*"; }
err()  { printf '\033[1;31m[cc-haha]\033[0m %s\n' "$*" >&2; }

show_help() {
  sed -n '3,38p' "$0" | sed 's/^# \{0,1\}//'
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --cn) CN_MIRROR=1; shift ;;
    --with-browser) WITH_BROWSER=1; shift ;;
    --no-browser) WITH_BROWSER=0; shift ;;
    --with-h5) SKIP_H5_BUILD=0; shift ;;
    --no-service) NO_SERVICE=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --public-url) PUBLIC_URL="${2:?--public-url requires a URL}"; shift 2 ;;
    --public-url=*) PUBLIC_URL="${1#*=}"; shift ;;
    --port) PORT="${2:?--port requires a value}"; shift 2 ;;
    --port=*) PORT="${1#*=}"; shift ;;
    --host) HOST="${2:?--host requires a value}"; shift 2 ;;
    --host=*) HOST="${1#*=}"; shift ;;
    --workspace-root) WORKSPACE_ROOT="${2:?--workspace-root requires a path}"; shift 2 ;;
    --workspace-root=*) WORKSPACE_ROOT="${1#*=}"; shift ;;
    --install-dir) INSTALL_DIR="${2:?--install-dir requires a path}"; shift 2 ;;
    --install-dir=*) INSTALL_DIR="${1#*=}"; shift ;;
    -h|--help) show_help; exit 0 ;;
    *) err "Unknown option: $1"; show_help; exit 1 ;;
  esac
done

if [ -n "$PUBLIC_URL" ]; then
  case "$PUBLIC_URL" in
    http://*|https://*) PUBLIC_URL="${PUBLIC_URL%/}" ;;
    *) err "Invalid --public-url: ${PUBLIC_URL} (must start with http:// or https://)"; exit 1 ;;
  esac
fi

OS="$(uname -s)"
ARCH="$(uname -m)"
IS_ROOT=0
if [ "$(id -u)" -eq 0 ]; then
  IS_ROOT=1
fi

if [ "$IS_ROOT" -eq 1 ] && [ "$OS" = "Darwin" ]; then
  err "On macOS, please run this installer as your normal user (not root)."
  exit 1
fi

if [ "$IS_ROOT" -eq 1 ]; then
  TARGET_USER="$RUN_USER"
  TARGET_HOME="/home/${TARGET_USER}"
  INSTALL_DIR="${INSTALL_DIR:-/opt/cc-haha-server}"
  WORKSPACE_ROOT="${WORKSPACE_ROOT:-${TARGET_HOME}/projects}"
  BIN_DIR="/usr/local/bin"
else
  TARGET_USER="$(whoami)"
  TARGET_HOME="$HOME"
  INSTALL_DIR="${INSTALL_DIR:-$HOME/.local/share/cc-haha-server}"
  WORKSPACE_ROOT="${WORKSPACE_ROOT:-$HOME/projects}"
  BIN_DIR="$HOME/.local/bin"
fi

run_priv() {
  if [ "$IS_ROOT" -eq 1 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

run_as_target() {
  if [ "$IS_ROOT" -eq 1 ]; then
    (
      # runuser -u and non-login su preserve root's HOME=/root by default, which
      # makes tools like bun.sh/install and `bun install` fail with EACCES under
      # /root when running as TARGET_USER. Always reset user/home env vars.
      local target_env=(
        "HOME=${TARGET_HOME}"
        "USER=${TARGET_USER}"
        "LOGNAME=${TARGET_USER}"
        "BUN_INSTALL=${TARGET_HOME}/.bun"
        "XDG_CONFIG_HOME=${TARGET_HOME}/.config"
        "XDG_CACHE_HOME=${TARGET_HOME}/.cache"
        "XDG_DATA_HOME=${TARGET_HOME}/.local/share"
      )
      if command -v runuser >/dev/null 2>&1; then
        if ! runuser -u "$TARGET_USER" -- test -x "$PWD" 2>/dev/null; then
          cd "$TARGET_HOME" 2>/dev/null || cd /
        fi
        exec runuser -u "$TARGET_USER" -- env "${target_env[@]}" "$@"
      else
        cd "$TARGET_HOME" 2>/dev/null || cd /
        exec su -s /bin/bash "$TARGET_USER" -c "$(printf '%q ' env "${target_env[@]}" "$@")"
      fi
    )
  else
    "$@"
  fi
}

do_uninstall() {
  log "Uninstalling CC-Haha Standalone Server..."
  if [ "$OS" = "Linux" ] && command -v systemctl >/dev/null 2>&1; then
    if [ -f /etc/systemd/system/cc-haha-server.service ]; then
      run_priv systemctl disable --now cc-haha-server.service 2>/dev/null || true
      run_priv rm -f /etc/systemd/system/cc-haha-server.service
      run_priv systemctl daemon-reload 2>/dev/null || true
      log "Removed system systemd service: /etc/systemd/system/cc-haha-server.service"
    fi
    if [ "$IS_ROOT" -eq 0 ] && [ -f "$HOME/.config/systemd/user/cc-haha-server.service" ]; then
      systemctl --user disable --now cc-haha-server.service 2>/dev/null || true
      rm -f "$HOME/.config/systemd/user/cc-haha-server.service"
      systemctl --user daemon-reload 2>/dev/null || true
      log "Removed user systemd service: $HOME/.config/systemd/user/cc-haha-server.service"
    fi
  elif [ "$OS" = "Darwin" ]; then
    local plist_path="$HOME/Library/LaunchAgents/dev.cchaha.server.plist"
    if [ -f "$plist_path" ]; then
      launchctl unload "$plist_path" 2>/dev/null || true
      rm -f "$plist_path"
      log "Removed launchd agent: $plist_path"
    fi
  fi

  rm -f "${BIN_DIR}/cc-haha-server" "${BIN_DIR}/claude-haha" 2>/dev/null || \
    run_priv rm -f "${BIN_DIR}/cc-haha-server" "${BIN_DIR}/claude-haha" 2>/dev/null || true
  if [ -d "$INSTALL_DIR" ]; then
    rm -rf "$INSTALL_DIR" 2>/dev/null || run_priv rm -rf "$INSTALL_DIR"
    log "Removed installation directory: $INSTALL_DIR"
  fi
  log "Uninstall complete. User data was preserved at ${TARGET_HOME}/.claude and ${WORKSPACE_ROOT}."
  exit 0
}

if [ "$UNINSTALL" -eq 1 ]; then
  do_uninstall
fi

log "Detected host: ${OS}/${ARCH} (invoker: $(whoami), service user: ${TARGET_USER})"

if [ "$CN_MIRROR" = "1" ]; then
  export NPM_CONFIG_REGISTRY="https://registry.npmmirror.com"
  export BUN_CONFIG_REGISTRY="https://registry.npmmirror.com"
  log "China mirror mode enabled (--cn): using registry.npmmirror.com for package downloads."
fi

ensure_target_user() {
  if [ "$IS_ROOT" -eq 1 ] && [ "$OS" = "Linux" ]; then
    if ! id -u "$TARGET_USER" >/dev/null 2>&1; then
      log "Creating dedicated non-root system user '${TARGET_USER}'..."
      useradd --system --create-home --home-dir "$TARGET_HOME" --shell /bin/bash "$TARGET_USER"
    fi
    TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
    if [ -z "$TARGET_HOME" ]; then
      TARGET_HOME="/home/${TARGET_USER}"
    fi
    mkdir -p "$TARGET_HOME" "$TARGET_HOME/.claude" "$WORKSPACE_ROOT"
    chown "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME"
    chown -R "${TARGET_USER}:${TARGET_USER}" "$TARGET_HOME/.claude" "$WORKSPACE_ROOT"
  fi
}

warn_proxy_env_if_set() {
  local proxy_val="${https_proxy:-${HTTPS_PROXY:-${http_proxy:-${HTTP_PROXY:-}}}}"
  if [ -n "$proxy_val" ]; then
    err "Detected proxy in shell environment (${proxy_val})."
    err "If that local proxy is offline or returning 502, retry after: unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY"
  fi
}

ensure_linux_deps() {
  if command -v apt-get >/dev/null 2>&1; then
    local missing=()
    local required_bins=(git rg curl python3 unzip ssh)
    if [ "$SKIP_H5_BUILD" != "1" ]; then
      required_bins+=(node make g++)
    fi
    for bin in "${required_bins[@]}"; do
      command -v "$bin" >/dev/null 2>&1 || missing+=("$bin")
    done
    local apt_pkgs=()
    if [ ! -f /etc/ssl/certs/ca-certificates.crt ]; then
      apt_pkgs+=(ca-certificates)
    fi
    for bin in "${missing[@]}"; do
      case "$bin" in
        rg) apt_pkgs+=(ripgrep) ;;
        ssh) apt_pkgs+=(openssh-client) ;;
        node) apt_pkgs+=(nodejs npm) ;;
        make|g++) apt_pkgs+=(build-essential) ;;
        *) apt_pkgs+=("$bin") ;;
      esac
    done
    local need_apt_update=0
    if [ "${#apt_pkgs[@]}" -gt 0 ] || [ "$WITH_BROWSER" = "1" ]; then
      need_apt_update=1
    fi
    if [ "$need_apt_update" -eq 1 ]; then
      run_priv env DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFOLD=1 apt-get update -y </dev/null || \
        warn "apt-get update reported warnings (e.g. third-party repo GPG keys); continuing with existing package index."
    fi
    if [ "${#apt_pkgs[@]}" -gt 0 ]; then
      log "Installing Linux packages via apt-get: ${apt_pkgs[*]}"
      run_priv env DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFOLD=1 apt-get install -y \
        --no-install-recommends \
        -o Dpkg::Options::="--force-confdef" \
        -o Dpkg::Options::="--force-confold" \
        "${apt_pkgs[@]}" </dev/null
    fi
  elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
    local pm="dnf"
    command -v dnf >/dev/null 2>&1 || pm="yum"
    local pkgs=()
    command -v git >/dev/null 2>&1 || pkgs+=(git)
    command -v curl >/dev/null 2>&1 || pkgs+=(curl)
    command -v python3 >/dev/null 2>&1 || pkgs+=(python3)
    command -v unzip >/dev/null 2>&1 || pkgs+=(unzip)
    command -v ssh >/dev/null 2>&1 || pkgs+=(openssh-clients)
    if [ "$SKIP_H5_BUILD" != "1" ]; then
      command -v node >/dev/null 2>&1 || pkgs+=(nodejs npm)
      command -v g++ >/dev/null 2>&1 || pkgs+=(gcc-c++ make)
    fi
    if [ "${#pkgs[@]}" -gt 0 ]; then
      log "Installing Linux packages via ${pm}: ${pkgs[*]}"
      run_priv "$pm" install -y ca-certificates "${pkgs[@]}"
    fi
    if ! command -v rg >/dev/null 2>&1; then
      run_priv "$pm" install -y ripgrep 2>/dev/null || warn "Optional package 'ripgrep' not available in default ${pm} repos; continuing."
    fi
  else
    warn "No supported package manager (apt-get/dnf/yum) detected. Ensure git, curl, unzip, and python3 are installed."
  fi
}

has_chromium_browser() {
  local candidate
  for candidate in \
    /usr/bin/google-chrome \
    /usr/bin/google-chrome-stable \
    /opt/google/chrome/chrome \
    /usr/bin/chromium \
    /usr/bin/microsoft-edge \
    /usr/bin/brave-browser \
    /snap/bin/chromium
  do
    if [ -x "$candidate" ]; then
      return 0
    fi
  done
  return 1
}

install_linux_browser() {
  # Best-effort: never fail the core server install if a mirror/distro lacks Chrome.
  if command -v apt-get >/dev/null 2>&1; then
    # Install CJK + Latin fonts so headless screenshots do not render tofu boxes.
    if ! dpkg -s fonts-noto-cjk >/dev/null 2>&1 || ! dpkg -s fonts-liberation >/dev/null 2>&1; then
      run_priv env DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFOLD=1 apt-get install -y \
        --no-install-recommends \
        -o Dpkg::Options::="--force-confdef" \
        -o Dpkg::Options::="--force-confold" \
        fonts-noto-cjk fonts-liberation </dev/null >/dev/null 2>&1 || \
        warn "Could not install CJK fonts (fonts-noto-cjk); continuing."
    fi

    if has_chromium_browser; then
      log "Detected existing Chromium-based browser; skipping browser install."
      return 0
    fi

    # Debian provides a native non-Snap `chromium` package on amd64 and arm64.
    if apt-cache policy chromium 2>/dev/null | grep -Eq 'Candidate:[[:space:]]+[^[:space:]\(]'; then
      log "Installing native Chromium for remote Browser Use..."
      if run_priv env DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFOLD=1 apt-get install -y \
        --no-install-recommends \
        -o Dpkg::Options::="--force-confdef" \
        -o Dpkg::Options::="--force-confold" \
        chromium </dev/null; then
        return 0
      fi
    fi

    # On Ubuntu amd64, `chromium-browser` is a Snap transitional package that often
    # hits Snap/AppArmor confinement under the non-login `cchaha` systemd user.
    # Prefer Google Chrome's official .deb package instead.
    case "$ARCH" in
      x86_64|amd64)
        log "Installing Google Chrome (.deb) for remote Browser Use..."
        local tmp_deb
        tmp_deb="$(mktemp /tmp/cc-haha-chrome.XXXXXX.deb)"
        if curl -fsSL --connect-timeout 15 --max-time 180 \
          "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb" \
          -o "$tmp_deb"; then
          if run_priv env DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFOLD=1 apt-get install -y \
            --no-install-recommends \
            -o Dpkg::Options::="--force-confdef" \
            -o Dpkg::Options::="--force-confold" \
            "$tmp_deb" </dev/null; then
            rm -f "$tmp_deb"
            return 0
          fi
        else
          warn "Could not download Google Chrome .deb from dl.google.com; trying distro package fallback."
        fi
        rm -f "$tmp_deb"
        ;;
    esac

    if apt-cache policy chromium-browser 2>/dev/null | grep -Eq 'Candidate:[[:space:]]+[^[:space:]\(]'; then
      log "Installing chromium-browser fallback for remote Browser Use..."
      if run_priv env DEBIAN_FRONTEND=noninteractive UCF_FORCE_CONFOLD=1 apt-get install -y \
        --no-install-recommends \
        -o Dpkg::Options::="--force-confdef" \
        -o Dpkg::Options::="--force-confold" \
        chromium-browser </dev/null; then
        return 0
      fi
    fi

    warn "Could not automatically install Chrome/Chromium for remote Browser Use. Server installation will continue; install Chrome/Chromium manually or pass --no-browser to silence this check."
  elif command -v dnf >/dev/null 2>&1 || command -v yum >/dev/null 2>&1; then
    local pm="dnf"
    command -v dnf >/dev/null 2>&1 || pm="yum"
    run_priv "$pm" install -y google-noto-sans-cjk-ttc-fonts >/dev/null 2>&1 || \
      run_priv "$pm" install -y noto-sans-cjk-fonts >/dev/null 2>&1 || true

    if has_chromium_browser; then
      log "Detected existing Chromium-based browser; skipping browser install."
      return 0
    fi

    log "Installing headless Chrome/Chromium for remote Browser Use via ${pm}..."
    if run_priv "$pm" install -y chromium >/dev/null 2>&1; then
      return 0
    fi
    case "$ARCH" in
      x86_64|amd64)
        local tmp_rpm
        tmp_rpm="$(mktemp /tmp/cc-haha-chrome.XXXXXX.rpm)"
        if curl -fsSL --connect-timeout 15 --max-time 180 \
          "https://dl.google.com/linux/direct/google-chrome-stable_current_x86_64.rpm" \
          -o "$tmp_rpm"; then
          if run_priv "$pm" install -y "$tmp_rpm"; then
            rm -f "$tmp_rpm"
            return 0
          fi
        fi
        rm -f "$tmp_rpm"
        ;;
    esac
    warn "Could not automatically install Chrome/Chromium via ${pm}. Server installation will continue; install Chrome/Chromium manually or use Docker --profile browser."
  fi
}

install_bun_from_npmmirror() {
  local target_bun="${TARGET_HOME}/.bun/bin/bun"
  local pkg=""
  if [ "$OS" = "Linux" ]; then
    local musl_suffix=""
    if command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; then
      musl_suffix="-musl"
    fi
    case "$ARCH" in
      x86_64|amd64)
        local baseline_suffix=""
        if [ -r /proc/cpuinfo ] && ! grep -qwi avx2 /proc/cpuinfo 2>/dev/null; then
          baseline_suffix="-baseline"
        fi
        pkg="bun-linux-x64${musl_suffix}${baseline_suffix}"
        ;;
      aarch64|arm64)
        pkg="bun-linux-aarch64${musl_suffix}"
        ;;
      *)
        return 1
        ;;
    esac
  elif [ "$OS" = "Darwin" ]; then
    case "$ARCH" in
      arm64|aarch64) pkg="bun-darwin-aarch64" ;;
      x86_64) pkg="bun-darwin-x64" ;;
      *) return 1 ;;
    esac
  else
    return 1
  fi

  local tarball_url="https://registry.npmmirror.com/@oven/${pkg}/-/${pkg}-${BUN_VERSION}.tgz"
  log "Downloading Bun v${BUN_VERSION} (${pkg}) from registry.npmmirror.com..."
  local tmp_dir
  tmp_dir="$(mktemp -d)"
  if ! curl -fsSL --connect-timeout 15 --max-time 180 "$tarball_url" -o "${tmp_dir}/bun.tgz"; then
    rm -rf "$tmp_dir"
    return 1
  fi
  if ! tar -xzf "${tmp_dir}/bun.tgz" -C "$tmp_dir" || [ ! -f "${tmp_dir}/package/bin/bun" ]; then
    rm -rf "$tmp_dir"
    return 1
  fi

  mkdir -p "${TARGET_HOME}/.bun/bin"
  mv "${tmp_dir}/package/bin/bun" "$target_bun"
  chmod 0755 "$target_bun"
  ln -sf "$target_bun" "${TARGET_HOME}/.bun/bin/bunx"
  rm -rf "$tmp_dir"
  if [ "$IS_ROOT" -eq 1 ]; then
    chown -R "${TARGET_USER}:${TARGET_USER}" "${TARGET_HOME}/.bun"
  fi
  if ! run_as_target "$target_bun" --version >/dev/null 2>&1; then
    warn "Downloaded Bun binary from npmmirror failed self-check; falling back to ${BUN_INSTALL_URL}."
    rm -f "$target_bun" "${TARGET_HOME}/.bun/bin/bunx"
    return 1
  fi
  return 0
}

ensure_bun() {
  local target_bun="${TARGET_HOME}/.bun/bin/bun"
  if [ -x "$target_bun" ]; then
    BUN_BIN="$target_bun"
    return 0
  fi
  if [ "$IS_ROOT" -eq 0 ] && command -v bun >/dev/null 2>&1; then
    BUN_BIN="$(command -v bun)"
    return 0
  fi
  if [ "$IS_ROOT" -eq 1 ] && [ -x /usr/local/bin/bun ]; then
    BUN_BIN="/usr/local/bin/bun"
    return 0
  fi

  log "Installing Bun runtime for user '${TARGET_USER}'..."
  if [ "$CN_MIRROR" = "1" ] && [ "$BUN_INSTALL_URL_EXPLICIT" -eq 0 ]; then
    if install_bun_from_npmmirror && [ -x "$target_bun" ]; then
      BUN_BIN="$target_bun"
      log "Bun $(run_as_target "$BUN_BIN" --version) installed via npmmirror."
      return 0
    fi
    warn "npmmirror Bun download did not succeed; falling back to ${BUN_INSTALL_URL}."
  fi

  if ! run_as_target bash -c "set -o pipefail; curl -fsSL '${BUN_INSTALL_URL}' | bash"; then
    err "Failed to install Bun from ${BUN_INSTALL_URL}."
    warn_proxy_env_if_set
    err "If GitHub is slow/unreachable on this server, re-run with --cn or pass CC_HAHA_BUN_INSTALL_URL=<mirror>."
    exit 1
  fi
  if [ -x "$target_bun" ]; then
    BUN_BIN="$target_bun"
    return 0
  fi
  err "Bun installation completed but '${target_bun}' was not found."
  exit 1
}

if [ "$OS" = "Linux" ]; then
  ensure_linux_deps
  if [ "$WITH_BROWSER" = "1" ]; then
    install_linux_browser
  fi
  ensure_target_user
fi
ensure_bun

mkdir -p "$WORKSPACE_ROOT" "$(dirname "$INSTALL_DIR")"
if [ "$IS_ROOT" -eq 1 ]; then
  mkdir -p "$INSTALL_DIR"
  chown -R "${TARGET_USER}:${TARGET_USER}" "$INSTALL_DIR" "$WORKSPACE_ROOT"
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  log "Updating existing installation at $INSTALL_DIR..."
  if ! run_as_target git -C "$INSTALL_DIR" pull --ff-only; then
    err "git pull --ff-only failed in ${INSTALL_DIR}. Clean local changes or re-clone."
    warn_proxy_env_if_set
    exit 1
  fi
else
  log "Cloning CC-Haha into $INSTALL_DIR..."
  if [ -d "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
    err "Install directory '${INSTALL_DIR}' already exists and is not empty (and is not a git repo)."
    err "Clean it or pass --install-dir <other-path>."
    exit 1
  fi
  # Keep the pre-created empty directory owned by TARGET_USER so non-root `cchaha`
  # can clone directly into root-owned parent directories like /opt.
  if ! run_as_target git clone --depth 1 --single-branch --no-tags --progress "$REPO_URL" "$INSTALL_DIR" || [ ! -f "$INSTALL_DIR/package.json" ]; then
    err "Failed to clone repository from ${REPO_URL}."
    warn_proxy_env_if_set
    err "For servers in China where github.com is slow or throttled, re-run with CC_HAHA_REPO_URL=<your-git-mirror>."
    exit 1
  fi
fi

BUN_INSTALL_ARGS=()
if [ "$CN_MIRROR" = "1" ]; then
  BUN_INSTALL_ARGS+=(--registry=https://registry.npmmirror.com)
fi

log "Installing server & adapter dependencies..."
run_as_target bash -c "cd '$INSTALL_DIR' && '${BUN_BIN}' install --frozen-lockfile ${BUN_INSTALL_ARGS[*]:-}"
run_as_target bash -c "cd '$INSTALL_DIR/adapters' && '${BUN_BIN}' install ${BUN_INSTALL_ARGS[*]:-}"

if [ "$SKIP_H5_BUILD" != "1" ]; then
  local_node_major="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "${local_node_major:-0}" -lt 20 ]; then
    warn "Node.js v${local_node_major} detected; building H5/Desktop bundle requires Node >= 20 (Vite 8 + Expo)."
    warn "Skipping H5 build to avoid failure. Install Node 22+ and re-run with --with-h5 if you need browser H5."
  else
    log "Building static H5/Desktop bundle (--with-h5)..."
    run_as_target bash -c "cd '$INSTALL_DIR/mobile' && '${BUN_BIN}' install ${BUN_INSTALL_ARGS[*]:-}"
    run_as_target bash -c "cd '$INSTALL_DIR/desktop' && '${BUN_BIN}' install ${BUN_INSTALL_ARGS[*]:-} && '${BUN_BIN}' run build"
  fi
else
  log "Skipping H5 static frontend build (default; standalone Desktop remote mode does not need it. Pass --with-h5 to build)."
fi

APP_VERSION="$(run_as_target "$BUN_BIN" -e "console.log(require('${INSTALL_DIR}/desktop/package.json').version)" 2>/dev/null || echo '0.9.3')"

# Install convenient CLI shims: claude-haha and cc-haha-server
mkdir -p "$BIN_DIR"
if [ "$IS_ROOT" -eq 1 ]; then
  cat > "${BIN_DIR}/claude-haha" <<EOF
#!/usr/bin/env bash
set -euo pipefail
export APP_VERSION="${APP_VERSION}"
export CLAUDE_CONFIG_DIR="${TARGET_HOME}/.claude"
export SERVER_PORT="\${SERVER_PORT:-${PORT}}"
${PUBLIC_URL:+export CC_HAHA_PUBLIC_URL="\${CC_HAHA_PUBLIC_URL:-${PUBLIC_URL}}"}
if [ "\$(id -u)" -eq 0 ]; then
  if ! runuser -u "${TARGET_USER}" -- test -x "\$PWD" 2>/dev/null; then
    cd "${TARGET_HOME}" 2>/dev/null || cd "${INSTALL_DIR}"
  fi
  if [ -n "\${CALLER_DIR:-}" ] && ! runuser -u "${TARGET_USER}" -- test -x "\$CALLER_DIR" 2>/dev/null; then
    unset CALLER_DIR
  fi
  ENV_ARGS=(
    "HOME=${TARGET_HOME}"
    "USER=${TARGET_USER}"
    "LOGNAME=${TARGET_USER}"
    "BUN_INSTALL=${TARGET_HOME}/.bun"
    "XDG_CONFIG_HOME=${TARGET_HOME}/.config"
    "XDG_CACHE_HOME=${TARGET_HOME}/.cache"
    "XDG_DATA_HOME=${TARGET_HOME}/.local/share"
    "APP_VERSION=\${APP_VERSION}"
    "CLAUDE_CONFIG_DIR=\${CLAUDE_CONFIG_DIR}"
    "SERVER_PORT=\${SERVER_PORT}"
  )
  if [ -n "\${CC_HAHA_PUBLIC_URL:-}" ]; then
    ENV_ARGS+=("CC_HAHA_PUBLIC_URL=\${CC_HAHA_PUBLIC_URL}")
  fi
  exec runuser -u "${TARGET_USER}" -- env "\${ENV_ARGS[@]}" "${BUN_BIN}" --no-env-file run "${INSTALL_DIR}/bin/claude-haha" "\$@"
fi
exec "${BUN_BIN}" --no-env-file run "${INSTALL_DIR}/bin/claude-haha" "\$@"
EOF
  chmod 0755 "${BIN_DIR}/claude-haha"

  cat > "${BIN_DIR}/cc-haha-server" <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec "${BIN_DIR}/claude-haha" server "\$@"
EOF
  chmod 0755 "${BIN_DIR}/cc-haha-server"
else
  cat > "${BIN_DIR}/claude-haha" <<EOF
#!/usr/bin/env bash
set -euo pipefail
export APP_VERSION="${APP_VERSION}"
export SERVER_PORT="\${SERVER_PORT:-${PORT}}"
${PUBLIC_URL:+export CC_HAHA_PUBLIC_URL="\${CC_HAHA_PUBLIC_URL:-${PUBLIC_URL}}"}
exec "${BUN_BIN}" --no-env-file run "${INSTALL_DIR}/bin/claude-haha" "\$@"
EOF
  chmod +x "${BIN_DIR}/claude-haha"

  cat > "${BIN_DIR}/cc-haha-server" <<EOF
#!/usr/bin/env bash
set -euo pipefail
exec "${BIN_DIR}/claude-haha" server "\$@"
EOF
  chmod +x "${BIN_DIR}/cc-haha-server"

  case ":${PATH}:" in
    *":${BIN_DIR}:"*) ;;
    *) log "Note: add ${BIN_DIR} to your PATH (e.g. export PATH=\"\$HOME/.local/bin:\$PATH\") to run claude-haha / cc-haha-server directly." ;;
  esac
fi

check_port_conflict() {
  local service_active=0
  if [ "$OS" = "Linux" ] && command -v systemctl >/dev/null 2>&1; then
    if systemctl is-active --quiet cc-haha-server.service 2>/dev/null || \
       ([ "$IS_ROOT" -eq 0 ] && systemctl --user is-active --quiet cc-haha-server.service 2>/dev/null); then
      service_active=1
    fi
  fi
  if [ "$service_active" -eq 1 ]; then
    return 0
  fi

  local occupied=0
  if command -v ss >/dev/null 2>&1; then
    if ss -tln 2>/dev/null | grep -Eq "[:.]${PORT}[[:space:]]"; then
      occupied=1
    fi
  elif command -v lsof >/dev/null 2>&1; then
    if lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
      occupied=1
    fi
  fi
  if [ "$occupied" -eq 1 ]; then
    warn "Port ${PORT} appears to already be in use by another process!"
    warn "If startup fails, stop the conflicting process or re-run with --port <other-port>."
  fi
}

check_port_conflict

START_EXTRA_ARGS=""
if [ -n "$PUBLIC_URL" ]; then
  START_EXTRA_ARGS=" --public-url ${PUBLIC_URL}"
fi

register_system_systemd_service() {
  if ! command -v systemctl >/dev/null 2>&1; then
    return 1
  fi
  local unit_path="/etc/systemd/system/cc-haha-server.service"
  local tmp_unit
  tmp_unit="$(mktemp)"
  cat > "$tmp_unit" <<EOF
[Unit]
Description=CC-Haha Standalone Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${TARGET_USER}
Group=${TARGET_USER}
WorkingDirectory=${INSTALL_DIR}
Environment=NODE_ENV=production
Environment=HOME=${TARGET_HOME}
Environment=APP_VERSION=${APP_VERSION}
Environment=CLAUDE_CONFIG_DIR=${TARGET_HOME}/.claude
Environment=CC_HAHA_SERVER_MODE=remote
${PUBLIC_URL:+Environment=CC_HAHA_PUBLIC_URL=${PUBLIC_URL}}
Environment=PATH=$(dirname "$BUN_BIN"):/usr/local/bin:/usr/bin:/bin
ExecStart=${BUN_BIN} --no-env-file run ${INSTALL_DIR}/bin/claude-haha server start --host ${HOST} --port ${PORT} --workspace-root ${WORKSPACE_ROOT}${START_EXTRA_ARGS}
Restart=always
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=30
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
  run_priv mv "$tmp_unit" "$unit_path"
  run_priv chmod 0644 "$unit_path"
  run_priv systemctl daemon-reload
  run_priv systemctl enable cc-haha-server.service
  run_priv systemctl restart cc-haha-server.service
  log "System systemd service enabled & restarted: ${unit_path} (running as ${TARGET_USER})"
  return 0
}

register_user_systemd_service() {
  if ! command -v systemctl >/dev/null 2>&1; then
    return 1
  fi
  if ! systemctl --user show-environment >/dev/null 2>&1; then
    warn "systemd --user bus is unavailable in this shell session (common under su/root or non-login SSH)."
    if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      log "Falling back to system-level /etc/systemd/system/cc-haha-server.service..."
      register_system_systemd_service
      return $?
    fi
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
Environment=HOME=${TARGET_HOME}
Environment=APP_VERSION=${APP_VERSION}
Environment=CC_HAHA_SERVER_MODE=remote
${PUBLIC_URL:+Environment=CC_HAHA_PUBLIC_URL=${PUBLIC_URL}}
Environment=PATH=$(dirname "$BUN_BIN"):/usr/local/bin:/usr/bin:/bin
ExecStart=${BUN_BIN} --no-env-file run ${INSTALL_DIR}/bin/claude-haha server start --host ${HOST} --port ${PORT} --workspace-root ${WORKSPACE_ROOT}${START_EXTRA_ARGS}
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable cc-haha-server.service
  systemctl --user restart cc-haha-server.service
  if command -v loginctl >/dev/null 2>&1; then
    loginctl enable-linger "$(whoami)" 2>/dev/null || warn "Could not enable systemd user linger; run 'sudo loginctl enable-linger $(whoami)' so the server stays running after SSH logout."
  fi
  log "systemd user service enabled & restarted: cc-haha-server.service"
  return 0
}

register_launchd_service() {
  local plist_dir="$HOME/Library/LaunchAgents"
  local plist_path="$plist_dir/dev.cchaha.server.plist"
  mkdir -p "$plist_dir" "$HOME/Library/Logs"
  local extra_args_xml=""
  local extra_env_xml=""
  if [ -n "$PUBLIC_URL" ]; then
    extra_args_xml="    <string>--public-url</string>
    <string>${PUBLIC_URL}</string>"
    extra_env_xml="    <key>CC_HAHA_PUBLIC_URL</key>
    <string>${PUBLIC_URL}</string>"
  fi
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
${extra_args_xml}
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
${extra_env_xml}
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
  if [ "$OS" = "Linux" ]; then
    if [ "$IS_ROOT" -eq 1 ]; then
      register_system_systemd_service && SERVICE_STARTED=1 || true
    else
      register_user_systemd_service && SERVICE_STARTED=1 || true
    fi
  elif [ "$OS" = "Darwin" ]; then
    register_launchd_service && SERVICE_STARTED=1 || true
  fi
fi

# Wait for health endpoint and generate a fresh one-time pairing code
if [ "$SERVICE_STARTED" -eq 1 ]; then
  HEALTH_OK=0
  for _ in $(seq 1 30); do
    if curl --noproxy '*' -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
      HEALTH_OK=1
      break
    fi
    sleep 0.5
  done

  if [ "$HEALTH_OK" -eq 1 ]; then
    log "Server is online! Generating a one-time pairing connect string..."
    PAIR_ARGS=(--url "http://127.0.0.1:${PORT}")
    if [ -n "$PUBLIC_URL" ]; then
      PAIR_ARGS+=(--public-url "$PUBLIC_URL")
    fi
    if ! "${BIN_DIR}/cc-haha-server" pair "${PAIR_ARGS[@]}"; then
      warn "Could not generate pairing string automatically; run '${BIN_DIR}/cc-haha-server pair' manually."
    fi
  else
    err "Server service was started but http://127.0.0.1:${PORT}/health did not respond within 15s."
    if [ "$OS" = "Linux" ]; then
      if [ "$IS_ROOT" -eq 1 ]; then
        err "Inspect logs with: journalctl -u cc-haha-server.service -n 50 --no-pager"
      else
        err "Inspect logs with: journalctl --user -u cc-haha-server.service -n 50 --no-pager"
      fi
    fi
  fi
else
  log "Installation complete. Start manually with:"
  echo "  ${BIN_DIR}/cc-haha-server start --host ${HOST} --port ${PORT} --workspace-root ${WORKSPACE_ROOT}${START_EXTRA_ARGS}"
fi

if [ "$OS" = "Linux" ]; then
  if command -v ufw >/dev/null 2>&1 && run_priv ufw status 2>/dev/null | grep -qi "Status: active"; then
    warn "UFW firewall is active. Allow port ${PORT} if connecting directly: sudo ufw allow ${PORT}/tcp"
  elif command -v firewall-cmd >/dev/null 2>&1 && run_priv firewall-cmd --state >/dev/null 2>&1; then
    warn "firewalld is active. Allow port ${PORT} if connecting directly: sudo firewall-cmd --permanent --add-port=${PORT}/tcp && sudo firewall-cmd --reload"
  fi
  if [ "$HOST" = "0.0.0.0" ] && [ -z "$PUBLIC_URL" ]; then
    warn "Cloud VPS reminder (Tencent Cloud / Alibaba Cloud / AWS):"
    warn "  1. Recommended: connect via Tailscale or Cloudflare Tunnel (zero open ports, encrypted)."
    warn "  2. Domain + HTTPS proxy (Caddy/Nginx): allow TCP 80/443 in Cloud Security Group, bind server to 127.0.0.1, and pass --public-url https://your-domain."
    warn "  3. Direct IP test only: open TCP ${PORT} in Cloud Security Group (avoid plaintext HTTP on public IPs long-term)."
  fi
fi
