FROM postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea AS postgres

FROM redis:7-alpine@sha256:858f009f9709ce576febc734aa78b8f6d624b82571f9ddb6bda4377c833b3499 AS redis

FROM oven/bun:1.3.13 AS dependencies

WORKDIR /workspace

COPY package.json bun.lock pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json biome.jsonc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/crawler/package.json apps/crawler/package.json
COPY packages/device-adapter/package.json packages/device-adapter/package.json
COPY packages/task-execution/package.json packages/task-execution/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/storage-adapter/package.json packages/storage-adapter/package.json

RUN bun install --frozen-lockfile

FROM ghcr.io/sagernet/sing-box:v1.12.12@sha256:2b3c5449f5cae0268a28853193f40ed8a7d8943c241bc47d1f3218cc9be914c7 AS proxy-core

FROM oven/bun:1.3.13 AS mihomo

ARG TARGETARCH=amd64
RUN arch=amd64; sha=d066f77fd9210d5f280877d4e35fd84f4711c43bd8905335946b9b0b1f128094; \
    if [ "$TARGETARCH" = "arm64" ]; then arch=arm64; sha=5035df7d6ae01ab33090fe612ec1b98ccc68917f03a97fb62ed474dc0b99cdcc; fi; \
    export MIHOMO_URL="https://github.com/MetaCubeX/mihomo/releases/download/v1.19.19/mihomo-linux-${arch}-v1.19.19.gz"; \
    export MIHOMO_SHA256="$sha"; \
    bun -e 'const res = await fetch(process.env.MIHOMO_URL); if (!res.ok) throw new Error(String(res.status)); const packed = new Uint8Array(await res.arrayBuffer()); const actual = new Bun.CryptoHasher("sha256").update(packed).digest("hex"); if (actual !== process.env.MIHOMO_SHA256) throw new Error(`mihomo sha256 mismatch: expected ${process.env.MIHOMO_SHA256}, got ${actual}`); await Bun.write("/usr/local/bin/mihomo", Bun.gunzipSync(packed))' \
 && chmod 755 /usr/local/bin/mihomo

FROM dependencies AS api

COPY --from=proxy-core /usr/local/bin/sing-box /usr/local/bin/sing-box
COPY --from=mihomo /usr/local/bin/mihomo /usr/local/bin/mihomo

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

CMD ["bun", "apps/api/src/main.ts"]

FROM dependencies AS worker

COPY . .

ENV NODE_ENV=production

CMD ["bun", "apps/worker/src/main.ts"]

# TikTok public statistics collector. Kept apart so Chromium never enters the API image.
FROM dependencies AS crawler

# The browser build and its system libraries must match the installed Playwright version.
RUN cd apps/crawler && bun --bun run install-browser -- --with-deps

COPY . .

ENV NODE_ENV=production

CMD ["bun", "apps/crawler/src/main.ts"]

FROM dependencies AS web-build

COPY . .

RUN bun run --cwd apps/web build

FROM nginx:1.27-alpine AS web

COPY infra/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /workspace/apps/web/dist /usr/share/nginx/html

EXPOSE 80
