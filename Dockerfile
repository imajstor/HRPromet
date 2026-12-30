FROM node:22-bookworm-slim

# Native build toolchain for better-sqlite3 fallback + curl for container healthcheck
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    ca-certificates \
    curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install dependencies first for Docker layer caching
COPY package.json ./
RUN npm install --no-audit --no-fund

# Copy application source (web server + standalone collector/ETL worker)
COPY index.html vite.config.ts tsconfig.json metadata.json server.ts collector-worker.ts ./
COPY server ./server
COPY src ./src

# Build production frontend bundle into dist/
RUN npm run build && npm prune --omit=dev

# Ensure persistent SQLite directory and seed snapshot directory exist and are writable by non-root user
COPY seed ./seed
RUN mkdir -p /app/data /app/seed && chown -R node:node /app

USER node

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-3000}/api/auth/status" || exit 1

CMD ["node", "server.ts"]
