FROM node:22-slim

WORKDIR /app

RUN groupadd -g 65532 avatar && useradd -u 65532 -g avatar -d /app -s /sbin/nologin avatar \
  && chown avatar:avatar /app \
  && chmod 0755 /app

COPY package.json package-lock.json check-lock-provenance.mjs ./
RUN node ./check-lock-provenance.mjs package-lock.json \\
    && npm ci --omit=dev --registry=https://registry.npmjs.org/ \\
    && npm cache clean --force

COPY --chown=avatar:avatar --chmod=0644 index.js healthcheck.js serviceIdentity.js ./

RUN mkdir -p /tmp && chown avatar:avatar /tmp
USER avatar

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node /app/healthcheck.js

CMD ["node", "index.js"]
