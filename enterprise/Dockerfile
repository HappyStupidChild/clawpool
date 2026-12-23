ARG BASE_IMAGE=node:24-bookworm-slim
ARG DEPENDENCIES=registry
FROM ${BASE_IMAGE} AS registry
WORKDIR /deps
COPY enterprise/package*.json ./
RUN npm ci --ignore-scripts --omit=dev --no-audit --no-fund

# For isolated builds, run npm ci in a clean staging directory first.
FROM ${BASE_IMAGE} AS prepared
COPY enterprise/node_modules/ /deps/node_modules/

FROM ${DEPENDENCIES} AS dependencies
FROM ${BASE_IMAGE}
WORKDIR /app
COPY --from=dependencies /deps/node_modules/ enterprise/node_modules/
COPY enterprise/*.mjs enterprise/package*.json enterprise/
COPY package.json LICENSE NOTICE THIRD_PARTY_NOTICES.md server.mjs ./
COPY upstream/sources.lock.json ./upstream/
COPY lib/ ./lib/
COPY ops/recovery.mjs ./ops/
COPY integrations/openapi.json ./integrations/
COPY web/ ./web/
RUN chmod -R a+rX /app && mkdir /app/backups && chown node:node /app/backups && chmod 0700 /app/backups
ARG CLAWPOOL_SOURCE_REVISION=""
LABEL org.opencontainers.image.revision="${CLAWPOOL_SOURCE_REVISION}"
ENV CLAWPOOL_SOURCE_REVISION="${CLAWPOOL_SOURCE_REVISION}" NODE_ENV=production HOST=0.0.0.0 PORT=4310 CLAWPOOL_HA_DIR=/work
USER node
EXPOSE 4310
CMD ["node","enterprise/watch.mjs"]
