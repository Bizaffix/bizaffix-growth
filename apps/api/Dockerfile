# Build from the repository root:  docker build -f apps/api/Dockerfile .
FROM node:22-slim AS build
RUN corepack enable && apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
# prisma generate needs a syntactically valid URL; no connection is made at build time.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm --filter @bizaffix/shared build \
 && DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm --filter @bizaffix/api build \
 && pnpm --filter @bizaffix/api deploy --prod --legacy /out \
 && cp -r apps/api/dist apps/api/prisma apps/api/prisma.config.ts /out/
# Location database for website analytics (country and city of visitors). The build continues without it.
RUN node apps/api/scripts/fetch-geoip.mjs /out/geoip/dbip-city-lite.mmdb

FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /out .
ENV NODE_ENV=production API_PORT=4000 GEOIP_DB_PATH=/app/geoip/dbip-city-lite.mmdb
EXPOSE 4000
USER node
# Apply pending database migrations, then start.
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && node dist/main.js"]
