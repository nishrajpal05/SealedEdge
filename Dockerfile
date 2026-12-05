FROM node:22-slim

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json tsconfig.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/agents/package.json packages/agents/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/ens/package.json packages/ens/package.json
COPY packages/hedera/package.json packages/hedera/package.json
COPY packages/strategies/package.json packages/strategies/package.json
COPY scripts/package.json scripts/package.json

RUN pnpm install --frozen-lockfile

COPY apps/api apps/api
COPY config config
COPY packages packages
COPY scripts scripts

RUN mkdir -p /app/data /app/logs

ENV NODE_ENV=production
CMD ["pnpm", "--filter", "@sealededge/api", "start"]
