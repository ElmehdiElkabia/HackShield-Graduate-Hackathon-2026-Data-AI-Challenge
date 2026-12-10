# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS dependencies
WORKDIR /app/apps/web
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM dependencies AS generated
# root-env.mjs finds no .env in the image (none is in the build context): it is a no-op here.
COPY apps/web/next.config.ts apps/web/tsconfig.json apps/web/prisma.config.ts apps/web/root-env.mjs ./
COPY apps/web/src/ ./src/
COPY apps/web/prisma/ ./prisma/
COPY apps/web/public/ ./public/
COPY data/sample-claim/ /app/data/sample-claim/
COPY data/synthetic-dataset/ /app/data/synthetic-dataset/
COPY contracts/evidence-store.schema.json /app/contracts/
RUN ./node_modules/.bin/prisma generate
FROM generated AS build
ENV NEXT_TELEMETRY_DISABLED=1 VERICLAIM_STANDALONE=true
RUN npm exec -- next build

FROM dependencies AS release
COPY apps/web/prisma.config.ts apps/web/root-env.mjs ./
COPY apps/web/prisma/ ./prisma/
COPY apps/web/src/lib/auth/ ./src/lib/auth/
COPY apps/web/src/lib/files/storage.ts apps/web/src/lib/files/detect.ts ./src/lib/files/
COPY apps/web/src/lib/claim-files.ts ./src/lib/claim-files.ts
COPY --from=generated /app/apps/web/src/generated/ ./src/generated/
COPY data/sample-claim/ /app/data/sample-claim/
COPY data/synthetic-dataset/ /app/data/synthetic-dataset/
COPY scripts/ops/load-samples.mjs /app/scripts/ops/load-samples.mjs
ENV NODE_ENV=production FILE_STORAGE_ROOT=/var/lib/vericlaim/files
RUN chmod -R a+rX prisma /app/data /app/scripts && install -d -m 0700 -o node -g node /var/lib/vericlaim/files
USER node
ENTRYPOINT ["/bin/sh", "prisma/docker-env.sh"]
CMD ["/bin/sh", "prisma/docker-seed.sh"]

FROM node:24-bookworm-slim AS runtime
WORKDIR /app/apps/web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 FILE_STORAGE_ROOT=/var/lib/vericlaim/files
COPY --from=build /app/apps/web/.next/standalone/ /app/
COPY --from=build /app/apps/web/.next/static/ ./.next/static/
COPY --from=build /app/apps/web/public/ ./public/
COPY --from=build /app/data/ /app/data/
COPY --from=build /app/contracts/ /app/contracts/
COPY apps/web/prisma/start-web.mjs apps/web/prisma/docker-env.sh ./
RUN chmod -R a+rX /app/data /app/contracts public .next/static && install -d -m 0700 -o node -g node /var/lib/vericlaim/files
USER node
EXPOSE 3000
ENTRYPOINT ["/bin/sh", "docker-env.sh"]
CMD ["node", "start-web.mjs"]
