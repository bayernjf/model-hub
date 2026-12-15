# ---- builder: install full deps and compile all workspaces ----
# node:22-slim pinned by digest (Node 22.23.4 / bookworm-slim). Docker Hub is
# unreachable from this workstation, so the digest comes from the locally
# cached image (`node@sha256:de170b39…`); refresh it deliberately, never by
# falling back to a floating tag.
FROM node:22-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d AS builder
WORKDIR /app

# Copy workspace manifests first so dependency installation is cached
# independently from source changes.
COPY package.json package-lock.json ./
COPY apps/hub/package.json apps/hub/package.json
COPY apps/hub/web/package.json apps/hub/web/package.json
COPY packages/model-kit/package.json packages/model-kit/package.json
RUN npm ci --ignore-scripts

# TypeScript configs and sources.
COPY tsconfig.base.json ./
COPY apps/hub/tsconfig.json apps/hub/tsconfig.build.json apps/hub/
COPY packages/model-kit/tsconfig.json packages/model-kit/tsconfig.build.json packages/model-kit/
COPY apps/hub/src apps/hub/src
COPY packages/model-kit/src packages/model-kit/src
# Astro admin console: config, source and static assets.
COPY apps/hub/web/astro.config.mjs apps/hub/web/astro.config.mjs
COPY apps/hub/web/tsconfig.json apps/hub/web/tsconfig.json
COPY apps/hub/web/src apps/hub/web/src
# Astro copies public/ into dist/ verbatim. Without this line the tab icon
# exists in the repo and never reaches the image — which is how web-guard's
# `/favicon` allowlist came to guard nothing at all.
COPY apps/hub/web/public apps/hub/web/public
RUN npm run build

# ---- runner: production dependencies only, non-root ----
FROM node:22-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d AS runner
ENV NODE_ENV=production \
    HUB_PORT=8791 \
    HUB_DATA_DIR=/data
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/hub/package.json apps/hub/package.json
COPY apps/hub/web/package.json apps/hub/web/package.json
COPY packages/model-kit/package.json packages/model-kit/package.json
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --from=builder --chown=node:node /app/apps/hub/dist apps/hub/dist
COPY --from=builder --chown=node:node /app/apps/hub/web/dist apps/hub/web/dist
COPY --from=builder --chown=node:node /app/packages/model-kit/dist packages/model-kit/dist
COPY --chown=node:node db db

RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 8791
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8791/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
# node:sqlite is still behind the experimental flag on Node 22.
CMD ["node", "--experimental-sqlite", "apps/hub/dist/server.js"]
