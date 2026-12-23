# syntax=docker/dockerfile:1
#
# Model Ledger web: Next.js static export served by unprivileged nginx.
# Build context is the REPOSITORY ROOT (the build reads ../content):
#
#   docker build -f web/Dockerfile -t model-ledger-web .
#
# Stages: deps (npm ci, cached) -> build (next build + content validation +
# CSP hashes + gzip) -> runtime (nginx, static files only).

# Pinned by tag AND digest (the multi-arch index digest, resolved 2026-12-23 with
# `docker buildx imagetools inspect <tag>`): a re-pushed tag cannot change the build.
# To update: bump the tag, resolve the new digest the same way, replace both together.
ARG NODE_IMAGE=node:22.24.0-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298
ARG NGINX_IMAGE=nginx/nginx-unprivileged:1.30.9-alpine3.24@sha256:b21a4fb0c5ab736b3f6f6f268d1b99880a1e5b3d45bab58791280ec317aaa25d

# ---------------------------------------------------------------- deps -------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app/web
ENV NEXT_TELEMETRY_DISABLED=1 \
    npm_config_update_notifier=false \
    npm_config_fund=false \
    npm_config_audit=false
COPY web/package.json web/package-lock.json ./
# Dev dependencies are needed to build (tailwind, typescript); none of them
# reach the final image. Debian (glibc) keeps prebuilt native modules such as
# @resvg/resvg-js working without a toolchain.
RUN --mount=type=cache,target=/root/.npm,sharing=locked \
    npm ci

# ---------------------------------------------------------------- build ------
FROM deps AS build
# Baked into the HTML/JS at build time (canonical URLs, feeds, sitemap).
ARG NEXT_PUBLIC_SITE_URL=https://openai.com.tr
ENV NEXT_PUBLIC_SITE_URL=${NEXT_PUBLIC_SITE_URL} \
    NODE_ENV=production
COPY content/ /app/content/
COPY web/ /app/web/
# The full build: `prebuild` runs the content quality gate (any ERROR fails the
# image build), then next build, then postbuild.
# No network from here on (BuildKit `--network=none`): dependencies are
# installed above, the fonts are self-hosted (next/font/local), and a build-time
# fetch in site code fails here exactly as it fails in the auditor's code gate,
# which builds with no network at all. The gate therefore judges the same build
# production ships.
RUN --network=none npm run build
COPY deploy/prepare-static.mjs /app/deploy/prepare-static.mjs
RUN --network=none node /app/deploy/prepare-static.mjs /app/web/out /app/csp-hashes.map
# Version marker: the commit this image was built from, served at /version.txt (no-store).
# The auditor's post-deploy check waits until the live site reports the merged commit (or a
# later one) before it checks health (agent/src/audit/deploy.ts). Coolify passes SOURCE_COMMIT
# to the build when Advanced > Build > "Source commit availability" is "Available during build"
# (deploy/agent/README.md).
# Declared after the build so a new commit does not invalidate the cached build layers; any
# value that is not 7-40 hex characters (absent, "unknown", injected text) becomes "unknown".
ARG SOURCE_COMMIT=unknown
RUN v="$(printf '%s' "$SOURCE_COMMIT" | tr 'A-F' 'a-f')"; \
    case "$v" in ''|*[!0-9a-f]*) v=unknown ;; esac; \
    if [ "$v" != unknown ] && { [ ${#v} -lt 7 ] || [ ${#v} -gt 40 ]; }; then v=unknown; fi; \
    printf '%s\n' "$v" > /app/web/out/version.txt

# ---------------------------------------------------------------- runtime ----
FROM ${NGINX_IMAGE} AS runtime
# Canonical production host: the only host served without `X-Robots-Tag:
# noindex`, the HSTS host and the www -> apex redirect target.
ENV CANONICAL_HOST=openai.com.tr \
    NGINX_ENVSUBST_FILTER=^CANONICAL_HOST$ \
    NGINX_ENTRYPOINT_QUIET_LOGS=1
USER root
RUN rm -f /etc/nginx/conf.d/default.conf
COPY deploy/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/csp-hashes.map /etc/nginx/csp-hashes.map
RUN rm -rf /usr/share/nginx/html/*
# Owned by root, read-only to the nginx user (uid 101).
COPY --from=build --chown=0:0 /app/web/out/ /usr/share/nginx/html/
USER 101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
