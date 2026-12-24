ARG BASE_IMAGE=node:24-bookworm-slim
FROM ${BASE_IMAGE}
ARG CLAWPOOL_DOCUMENT_TOOLS=1
RUN if [ "$CLAWPOOL_DOCUMENT_TOOLS" = "1" ]; then \
      apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=120 update -o APT::Update::Error-Mode=any && \
      DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        poppler-utils tesseract-ocr tesseract-ocr-chi-sim tesseract-ocr-chi-tra && \
      rm -rf /var/lib/apt/lists/*; \
    fi
WORKDIR /app
RUN mkdir /app/data && chown node:node /app/data && chmod 700 /app/data
COPY package.json LICENSE NOTICE THIRD_PARTY_NOTICES.md server.mjs ./
COPY upstream/sources.lock.json ./upstream/
COPY lib/ ./lib/
COPY ops/recovery.mjs ./ops/
COPY integrations/openapi.json ./integrations/
COPY web/ ./web/
# A private umask on the build host may leave copied modules at 0600.
# Normalize only application files. Keep the database directory private.
RUN chmod 0755 /app && chmod -R a+rX package.json LICENSE NOTICE THIRD_PARTY_NOTICES.md server.mjs upstream lib ops integrations web
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4310 DB_PATH=/app/data/clawpool.db
ARG CLAWPOOL_SOURCE_REVISION=""
LABEL org.opencontainers.image.revision="${CLAWPOOL_SOURCE_REVISION}"
ENV CLAWPOOL_SOURCE_REVISION="${CLAWPOOL_SOURCE_REVISION}"
USER node
EXPOSE 4310
HEALTHCHECK --interval=15s --timeout=4s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4310/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.mjs"]
