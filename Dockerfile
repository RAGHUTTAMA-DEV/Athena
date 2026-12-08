# Stage 1: Build
FROM node:22-slim AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Stage 2: Runtime
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

ARG INSTALL_PLAYWRIGHT=0
COPY package*.json ./
RUN npm ci --omit=dev && \
    if [ "$INSTALL_PLAYWRIGHT" = "1" ]; then npx playwright install --with-deps chromium; fi

COPY --from=builder /app/dist ./dist
COPY SOUL.md ./SOUL.md
COPY mcp_servers.example.json ./mcp_servers.example.json

RUN useradd --create-home --shell /bin/sh athena && \
    mkdir -p /app/data && chown -R athena:athena /app
USER athena

EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/api/startServer.js"]
