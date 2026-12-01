# syntax=docker/dockerfile:1

ARG APP_VERSION=0.9.2-docker
ARG INSTALL_CHROMIUM=0
ARG INSTALL_H5=0
ARG NODE_MAJOR=22

FROM oven/bun:1.4.3-debian AS deps
ARG INSTALL_H5=0
ARG NODE_MAJOR=22

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    python3 \
    build-essential \
    xz-utils \
  && if [ "$INSTALL_H5" = "1" ]; then \
       # Debian Bookworm ships Node 18, which is too old for Vite 8 / Expo web export.
       # Install official Node 22 LTS when building the optional static H5 bundle.
       ARCH="$(dpkg --print-architecture)"; \
       case "$ARCH" in \
         amd64) NODE_ARCH="x64" ;; \
         arm64) NODE_ARCH="arm64" ;; \
         *) echo "Unsupported arch: $ARCH" >&2; exit 1 ;; \
       esac; \
       NODE_VER="22.14.0"; \
       curl -fsSL "https://nodejs.org/dist/v${NODE_VER}/node-v${NODE_VER}-linux-${NODE_ARCH}.tar.xz" \
         | tar -xJ -C /usr/local --strip-components=1; \
     fi \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY adapters/package.json adapters/bun.lock* ./adapters/
RUN cd adapters && bun install

COPY mobile/package.json mobile/bun.lock* ./mobile/
COPY mobile/patches ./mobile/patches/
COPY desktop/package.json desktop/bun.lock* ./desktop/
RUN if [ "$INSTALL_H5" = "1" ]; then \
      (cd mobile && bun install) && (cd desktop && bun install); \
    fi

COPY . .
RUN mkdir -p /app/desktop/dist \
  && if [ "$INSTALL_H5" = "1" ]; then \
       cd desktop && bun run build; \
     fi

FROM oven/bun:1.4.3-debian AS runtime
ARG APP_VERSION=0.9.2-docker
ARG INSTALL_CHROMIUM=0

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    gosu \
    nodejs \
    npm \
    openssh-client \
    python3 \
    ripgrep \
  && if [ "$INSTALL_CHROMIUM" = "1" ]; then \
       apt-get install -y --no-install-recommends \
         chromium \
         fonts-noto-cjk \
         fonts-liberation \
         libnss3 \
         libatk-bridge2.0-0 \
         libdrm2 \
         libxkbcommon0 \
         libgbm1 \
         libasound2; \
     fi \
  && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 10001 cchaha \
  && useradd --uid 10001 --gid 10001 --create-home --shell /bin/bash cchaha \
  && mkdir -p /app /workspace /home/cchaha/.claude \
  && chown -R cchaha:cchaha /app /workspace /home/cchaha/.claude

WORKDIR /app

COPY --from=deps --chown=cchaha:cchaha /app/package.json /app/bun.lock ./
COPY --from=deps --chown=cchaha:cchaha /app/node_modules ./node_modules
COPY --from=deps --chown=cchaha:cchaha /app/bin ./bin
COPY --from=deps --chown=cchaha:cchaha /app/src ./src
COPY --from=deps --chown=cchaha:cchaha /app/adapters ./adapters
COPY --from=deps --chown=cchaha:cchaha /app/desktop/dist ./desktop/dist
COPY --chmod=0755 deploy/server/entrypoint.sh /usr/local/bin/cc-haha-entrypoint.sh
RUN printf '#!/usr/bin/env bash\nset -euo pipefail\nif [ "$(id -u)" -eq 0 ]; then\n  exec gosu cchaha bun --no-env-file run /app/bin/claude-haha "$@"\nfi\nexec bun --no-env-file run /app/bin/claude-haha "$@"\n' > /usr/local/bin/claude-haha \
  && chmod 0755 /usr/local/bin/claude-haha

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
  CMD curl -fsS http://127.0.0.1:3456/health >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/cc-haha-entrypoint.sh"]
CMD ["bun", "--no-env-file", "run", "./bin/claude-haha", "server", "start", "--host", "0.0.0.0", "--port", "3456", "--workspace-root", "/workspace"]
