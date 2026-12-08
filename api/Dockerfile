# API del Sistema Hotelero para el VPS (deploy/vps). Se construye desde la raíz del repositorio:
#   docker build -f api/Dockerfile .
FROM node:22-bookworm-slim
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates curl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY web/package.json ./web/package.json
COPY api ./api
# Incluye las dependencias de desarrollo: prisma (migraciones) y ts-node (datos iniciales) se usan en el servidor
RUN pnpm install --frozen-lockfile --filter api && pnpm --filter api build
WORKDIR /app/api
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD curl -fsS http://localhost:3000/api/health || exit 1
# Espera a MySQL, aplica las migraciones pendientes y arranca
CMD ["sh", "-c", "node scripts/wait-db.js && npx prisma migrate deploy && node dist/main.js"]
