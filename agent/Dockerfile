# syntax=docker/dockerfile:1
#
# Model Ledger content agent: orchestrator + scheduler (TypeScript run by tsx).
# Build context is ./agent:
#
#   docker build -t model-ledger-agent ./agent
#
# The package has no compile step: `npm start` is `tsx src/cli.ts scheduler`.
# So: check (typecheck with dev deps) -> deps (prod deps only) -> runtime.
# The runtime image also carries Node + npm + git because the publisher runs the
# website's own gates (`npm run build`, tests) inside the agent's clone of the
# repo, isolated with bubblewrap (src/publish/gates.ts), which also (re)installs
# web/ dependencies whenever web/package-lock.json changes.

# Pinned by tag AND digest (multi-arch index digest, resolved 2026-12-23 with
# `docker buildx imagetools inspect <tag>`); keep it equal to web/Dockerfile's NODE_IMAGE.
ARG NODE_IMAGE=node:22.24.0-trixie-slim@sha256:45721e27b64d8e502e2f73c1662ecc4ec1e21da6c750402cbff7b508b4e42298

# ---------------------------------------------------------------- check ------
FROM ${NODE_IMAGE} AS check
WORKDIR /app
ENV npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm,sharing=locked npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src/ src/
# Only the production sources are type-checked here (tsconfig.build.json): a type error
# in a test must not block the production image (`npm run typecheck` in agent/ still
# covers test/). A type error in src/ fails the image build. The marker file makes the
# final stage depend on this one so BuildKit cannot skip it.
RUN npx tsc --noEmit -p tsconfig.build.json && touch /typecheck.ok

# ---------------------------------------------------------------- deps -------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
ENV npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false
COPY package.json package-lock.json ./
# Debian (glibc) so the SDK's bundled native claude binary (linux-x64 / arm64
# optional dependency) installs and runs. tsx is a runtime dependency.
RUN --mount=type=cache,target=/root/.npm,sharing=locked npm ci --omit=dev \
 # npm also fetches the musl build of the SDK's native binary (~330 MB); a
 # glibc image never uses it.
 && rm -rf node_modules/@anthropic-ai/claude-agent-sdk-linux-*-musl

# ---------------------------------------------------------------- runtime ----
FROM ${NODE_IMAGE} AS runtime
# git + openssh-client: clone/pull/push over SSH with the deploy key.
# ca-certificates: TLS to the API and registries.
# bubblewrap + socat: the Agent SDK's Linux Bash sandbox (auditor role).
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client ca-certificates bubblewrap socat \
 && rm -rf /var/lib/apt/lists/*

# Browsers for the auditor's code gate (src/audit/gate.ts): the Playwright smoke/edge/SEO suites
# and the Lighthouse budgets of web/ run inside the gate sandbox and need Chromium and its
# system libraries. The Playwright version MUST equal the one pinned in web/package-lock.json
# (@playwright/test), or the suites look for a different browser build; bump both together.
# Installed to a fixed path outside HOME (the gate sandbox hides HOME); the gate passes
# PLAYWRIGHT_BROWSERS_PATH to the browser steps. Lighthouse (chrome-launcher) uses the same
# Chromium through CHROME_PATH. Adds roughly 400 MB to the image; skip with
# --build-arg AUDIT_BROWSERS=false when the auditor stays disabled (the gate's browser and perf
# steps then fail closed: AGENT_GATE_BROWSER_SUITES / AGENT_GATE_PERF must be set to false to run
# the gate without them).
ARG AUDIT_BROWSERS=true
ARG PLAYWRIGHT_VERSION=1.66.1
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
RUN if [ "$AUDIT_BROWSERS" = "true" ]; then \
      npm_config_cache=/tmp/npm-cache npx -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
      && rm -rf /tmp/npm-cache /var/lib/apt/lists/* \
      && chmod -R a+rX /opt/ms-playwright \
      && ln -s "$(find /opt/ms-playwright -path '*chrome-linux*/chrome' -type f | head -n 1)" /usr/local/bin/audit-chromium; \
    fi
ENV CHROME_PATH=/usr/local/bin/audit-chromium

# Non-root user. Node's image already has uid 1000 ("node"); use a distinct one.
RUN groupadd --gid 10001 agent \
 && useradd --uid 10001 --gid 10001 --create-home --home-dir /home/agent --shell /bin/bash agent \
 && mkdir -p /data \
 && chown agent:agent /data

# NODE_ENV is deliberately not set: the website gates run in this environment
# and need dev dependencies and their own NODE_ENV handling.
ENV AGENT_MODE=production \
    AGENT_REPO_DIR=/data/repo \
    NPM_CONFIG_CACHE=/data/npm-cache \
    NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false \
    NEXT_TELEMETRY_DISABLED=1 \
    GIT_TERMINAL_PROMPT=0 \
    HOME=/home/agent

WORKDIR /app
COPY --from=check /typecheck.ok /usr/share/typecheck.ok
COPY --from=deps --chown=root:root /app/node_modules ./node_modules
COPY --chown=root:root package.json package-lock.json tsconfig.json ./
COPY --chown=root:root src/ src/
COPY --chown=root:root migrations/ migrations/
# The scout's source registry seed (src/sources/registry.ts reads data/sources.json).
COPY --chown=root:root data/ data/
COPY --chown=root:root docker/entrypoint.sh docker/healthcheck.sh /usr/local/bin/
RUN chmod 0755 /usr/local/bin/entrypoint.sh /usr/local/bin/healthcheck.sh

USER agent
VOLUME ["/data"]
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
# Production start command, explicit: run the scheduler (it applies database
# migrations itself) until SIGTERM.
CMD ["node_modules/.bin/tsx", "src/cli.ts", "scheduler"]
HEALTHCHECK --interval=60s --timeout=20s --start-period=300s --retries=3 \
    CMD ["/usr/local/bin/healthcheck.sh"]
