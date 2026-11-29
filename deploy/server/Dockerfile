# syntax=docker/dockerfile:1

FROM oven/bun:1.4.3-debian AS deps
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    nodejs \
    npm \
    python3 \
    build-essential \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY adapters/package.json adapters/bun.lock* ./adapters/
RUN cd adapters && bun install

COPY mobile/package.json mobile/bun.lock* ./mobile/
RUN cd mobile && bun install

COPY desktop/package.json desktop/bun.lock* ./desktop/
RUN cd desktop && bun install

COPY . .
RUN cd desktop && bun run build

FROM oven/bun:1.4.3-debian AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    nodejs \
    npm \
    openssh-client \
    python3 \
    ripgrep \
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

USER cchaha

ENV NODE_ENV=production \
    CLAUDE_CONFIG_DIR=/home/cchaha/.claude \
    CLAUDE_H5_DIST_DIR=/app/desktop/dist \
    CC_HAHA_SERVER_MODE=remote \
    CC_HAHA_WORKSPACE_ROOTS=/workspace

VOLUME ["/home/cchaha/.claude", "/workspace"]

EXPOSE 3456

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3456/health >/dev/null || exit 1

CMD ["bun", "--no-env-file", "run", "./bin/claude-haha", "server", "start", "--host", "0.0.0.0", "--port", "3456", "--workspace-root", "/workspace"]
