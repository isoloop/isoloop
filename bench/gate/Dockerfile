# The benchmark gate's image (bench/gate/server-run.sh): Playwright's official
# image at the exact version in pnpm-workspace.yaml's catalog, with the
# browsers it ships, plus Node and pnpm at the versions the repo pins (.nvmrc,
# packageManager). Node 25+ ships no corepack, so pnpm comes from npm. A
# Playwright bump re-records the baseline in the same PR (M13 decision 10).
FROM mcr.microsoft.com/playwright:v1.65.1-noble
ARG NODE_VERSION=26.13.1
ARG NODE_SHA256=5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864
ARG PNPM_VERSION=12.16.1
RUN set -eux; \
  apt-get update; apt-get install -y --no-install-recommends curl ca-certificates xz-utils; \
  rm -rf /var/lib/apt/lists/*; \
  cd /tmp; \
  f="node-v${NODE_VERSION}-linux-x64.tar.xz"; \
  curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/$f"; \
  echo "${NODE_SHA256}  $f" | sha256sum -c -; \
  tar -xJf "$f" -C /usr/local --strip-components=1; \
  rm -f "$f"; \
  npm install -g --no-fund --no-audit "pnpm@${PNPM_VERSION}"; \
  node --version; pnpm --version
WORKDIR /work
