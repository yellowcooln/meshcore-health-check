FROM node:24-slim

# Base-image tags can lag behind Debian security repositories.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
COPY scripts/patch-meshcore-decoder.js ./scripts/patch-meshcore-decoder.js

# The runtime starts with node, not npm; do not ship unused package managers.
RUN npm ci --omit=dev --no-audit --fund=false \
    && npm cache clean --force \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
        /opt/yarn-v* /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY regions ./regions
COPY region-scopes.example.yml ./
COPY README.md HOWTO.md ENVIRONMENT.md AGENTS.md CHANGES.md LICENSE ./

ENV NODE_ENV=production
EXPOSE 3090

CMD ["node", "server.js"]
