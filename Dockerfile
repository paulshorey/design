# syntax=docker/dockerfile:1

FROM node:24-alpine AS base
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.28.1 --activate

# Local development image (hot reload via Vite + Node gateway, no host Node/pnpm needed)
FROM base AS dev
COPY . .
RUN pnpm install --frozen-lockfile || pnpm install
ENV PORT=3000
ENV HOST=0.0.0.0
EXPOSE 3000
CMD ["pnpm", "dev"]

# Production build stage
FROM base AS builder
COPY . .
RUN pnpm install --frozen-lockfile || pnpm install
RUN pnpm build
# Strip workspace node_modules before copying sites/ into runtime stage
RUN find /app/sites -name node_modules -type d -prune -exec rm -rf {} +

# Minimal production runtime image
FROM node:24-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/server ./server
COPY --from=builder /app/apps/marketing/dist ./apps/marketing/dist
COPY --from=builder /app/dist/zips ./dist/zips
COPY --from=builder /app/sites ./sites

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1

CMD ["node", "server/index.mjs"]
