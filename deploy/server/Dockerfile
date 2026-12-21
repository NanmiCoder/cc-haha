ARG BUN_IMAGE=oven/bun:1.4.3-debian
ARG APP_VERSION=0.9.3-docker
ARG INSTALL_CHROMIUM=0
ARG INSTALL_H5=0
ARG NODE_VERSION=22.14.0
ARG CN_MIRROR=0
ARG APT_MIRROR=
ARG NPM_REGISTRY=
ARG NODE_MIRROR=

FROM ${BUN_IMAGE} AS deps
ARG INSTALL_H5=0
ARG NODE_VERSION=22.14.0
ARG CN_MIRROR=0
ARG APT_MIRROR=
ARG NPM_REGISTRY=
ARG NODE_MIRROR=

# Only install build toolchain + Node 22 LTS when building the optional static H5 bundle.
# Default standalone server builds (`INSTALL_H5=0`) only need `bun install` and skip apt completely.
RUN if [ "$INSTALL_H5" = "1" ]; then \
      set -eu; \
      MIRROR="$APT_MIRROR"; \
      if [ -z "$MIRROR" ] && [ "$CN_MIRROR" = "1" ]; then \
        MIRROR="https://mirrors.aliyun.com"; \
      fi; \
      if [ -n "$MIRROR" ]; then \
        MIRROR="${MIRROR%/}"; \
        for f in /etc/apt/sources.list /etc/apt/sources.list.d/debian.sources; do \
          if [ -f "$f" ]; then \
            sed -i "s|http://deb.debian.org|${MIRROR}|g; s|https://deb.debian.org|${MIRROR}|g; s|http://security.debian.org|${MIRROR}|g; s|https://security.debian.org|${MIRROR}|g" "$f"; \
          fi; \
        done; \
      fi; \
      DEBIAN_FRONTEND=noninteractive apt-get update && \
      DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        python3 \
        build-essential \
        xz-utils && \
      ARCH="$(dpkg --print-architecture)"; \
      case "$ARCH" in \
        amd64) NODE_ARCH="x64" ;; \
        arm64) NODE_ARCH="arm64" ;; \
        *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;; \
      esac; \
      NODE_BASE="$NODE_MIRROR"; \
      if [ -z "$NODE_BASE" ]; then \
        if [ "$CN_MIRROR" = "1" ]; then \
          NODE_BASE="https://npmmirror.com/mirrors/node"; \
        else \
          NODE_BASE="https://nodejs.org/dist"; \
        fi; \
      fi; \
      curl -fsSL "${NODE_BASE%/}/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz" \
        | tar -xJ -C /usr/local --strip-components=1 && \
      rm -rf /var/lib/apt/lists/*; \
    fi

WORKDIR /app

COPY package.json bun.lock ./
RUN set -eu; \
    REG="$NPM_REGISTRY"; \
    if [ -z "$REG" ] && [ "$CN_MIRROR" = "1" ]; then REG="https://registry.npmmirror.com"; fi; \
    if [ -n "$REG" ]; then \
      bun install --frozen-lockfile --registry="$REG"; \
    else \
      bun install --frozen-lockfile; \
    fi

COPY adapters/package.json adapters/bun.lock* ./adapters/
RUN set -eu; \
    REG="$NPM_REGISTRY"; \
    if [ -z "$REG" ] && [ "$CN_MIRROR" = "1" ]; then REG="https://registry.npmmirror.com"; fi; \
    cd adapters; \
    if [ -n "$REG" ]; then \
      bun install --registry="$REG"; \
    else \
      bun install; \
    fi

COPY mobile/package.json mobile/bun.lock* ./mobile/
COPY mobile/patches ./mobile/patches/
COPY desktop/package.json desktop/bun.lock* ./desktop/
RUN set -eu; \
    if [ "$INSTALL_H5" = "1" ]; then \
      REG="$NPM_REGISTRY"; \
      if [ -z "$REG" ] && [ "$CN_MIRROR" = "1" ]; then REG="https://registry.npmmirror.com"; fi; \
      if [ -n "$REG" ]; then \
        (cd mobile && bun install --registry="$REG") && (cd desktop && bun install --registry="$REG"); \
      else \
        (cd mobile && bun install) && (cd desktop && bun install); \
      fi; \
    fi

COPY . .
RUN mkdir -p /app/desktop/dist \
  && if [ "$INSTALL_H5" = "1" ]; then \
       cd desktop && bun run build; \
     fi

FROM ${BUN_IMAGE} AS runtime
ARG APP_VERSION=0.9.3-docker
ARG INSTALL_CHROMIUM=0
ARG NODE_VERSION=22.14.0
ARG CN_MIRROR=0
ARG APT_MIRROR=
ARG NODE_MIRROR=

RUN set -eu; \
    MIRROR="$APT_MIRROR"; \
    if [ -z "$MIRROR" ] && [ "$CN_MIRROR" = "1" ]; then \
      MIRROR="https://mirrors.aliyun.com"; \
    fi; \
    if [ -n "$MIRROR" ]; then \
      MIRROR="${MIRROR%/}"; \
      for f in /etc/apt/sources.list /etc/apt/sources.list.d/debian.sources; do \
        if [ -f "$f" ]; then \
          sed -i "s|http://deb.debian.org|${MIRROR}|g; s|https://deb.debian.org|${MIRROR}|g; s|http://security.debian.org|${MIRROR}|g; s|https://security.debian.org|${MIRROR}|g" "$f"; \
        fi; \
      done; \
    fi; \
    DEBIAN_FRONTEND=noninteractive apt-get update && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      git \
      gosu \
      openssh-client \
      python3 \
      ripgrep \
      xz-utils && \
    ARCH="$(dpkg --print-architecture)"; \
    case "$ARCH" in \
      amd64) NODE_ARCH="x64" ;; \
      arm64) NODE_ARCH="arm64" ;; \
      *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;; \
    esac; \
    NODE_BASE="$NODE_MIRROR"; \
    if [ -z "$NODE_BASE" ]; then \
      if [ "$CN_MIRROR" = "1" ]; then \
        NODE_BASE="https://npmmirror.com/mirrors/node"; \
      else \
        NODE_BASE="https://nodejs.org/dist"; \
      fi; \
    fi; \
    curl -fsSL "${NODE_BASE%/}/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-${NODE_ARCH}.tar.xz" \
      | tar -xJ -C /usr/local --strip-components=1 && \
    if [ "$INSTALL_CHROMIUM" = "1" ]; then \
      DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        chromium \
        fonts-noto-cjk \
        fonts-liberation; \
    fi && \
    rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 10001 cchaha \
  && useradd --uid 10001 --gid 10001 --create-home --shell /bin/bash cchaha \
  && mkdir -p /app /workspace /home/cchaha/.claude \
  && chown -R cchaha:cchaha /app /workspace /home/cchaha/.claude

WORKDIR /app

COPY --from=deps --chown=cchaha:cchaha /app/package.json /app/bun.lock /app/bunfig.toml /app/preload.ts /app/tsconfig.json ./
COPY --from=deps --chown=cchaha:cchaha /app/node_modules ./node_modules
COPY --from=deps --chown=cchaha:cchaha /app/bin ./bin
COPY --from=deps --chown=cchaha:cchaha /app/src ./src
COPY --from=deps --chown=cchaha:cchaha /app/stubs ./stubs
COPY --from=deps --chown=cchaha:cchaha /app/adapters ./adapters
COPY --from=deps --chown=cchaha:cchaha /app/desktop/package.json ./desktop/package.json
COPY --from=deps --chown=cchaha:cchaha /app/desktop/dist ./desktop/dist
COPY deploy/server/entrypoint.sh /usr/local/bin/cc-haha-entrypoint.sh
RUN chmod 0755 /usr/local/bin/cc-haha-entrypoint.sh \
  && printf '%s\n' \
    '#!/usr/bin/env bash' \
    'set -euo pipefail' \
    'if [ "$(id -u)" -eq 0 ]; then' \
    '  if ! gosu cchaha test -x "$PWD" 2>/dev/null; then' \
    '    cd /app' \
    '  fi' \
    '  if [ -n "${CALLER_DIR:-}" ] && ! gosu cchaha test -x "$CALLER_DIR" 2>/dev/null; then' \
    '    unset CALLER_DIR' \
    '  fi' \
    '  exec gosu cchaha bun --no-env-file run /app/bin/claude-haha "$@"' \
    'fi' \
    'exec bun --no-env-file run /app/bin/claude-haha "$@"' \
    > /usr/local/bin/claude-haha \
  && printf '%s\n' \
    '#!/usr/bin/env bash' \
    'set -euo pipefail' \
    'exec /usr/local/bin/claude-haha server "$@"' \
    > /usr/local/bin/cc-haha-server \
  && chmod 0755 /usr/local/bin/claude-haha /usr/local/bin/cc-haha-server

ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    CLAUDE_CONFIG_DIR=/home/cchaha/.claude \
    CLAUDE_H5_DIST_DIR=/app/desktop/dist \
    CC_HAHA_SERVER_MODE=remote \
    CC_HAHA_WORKSPACE_ROOTS=/workspace \
    CC_HAHA_CHROME_NO_SANDBOX=1

VOLUME ["/home/cchaha/.claude", "/workspace"]

EXPOSE 3456

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl --noproxy '*' -fsS http://127.0.0.1:3456/health >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/cc-haha-entrypoint.sh"]
CMD ["bun", "--no-env-file", "run", "./bin/claude-haha", "server", "start", "--host", "0.0.0.0", "--port", "3456", "--workspace-root", "/workspace"]
