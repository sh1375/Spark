# Build only; never deploys or starts PostgreSQL.
ARG BUILD_IMAGE
ARG RUNTIME_IMAGE
FROM ${BUILD_IMAGE} AS builder
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOBIN=/out GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
RUN set -eux; \
    test "$(go env GOVERSION)" = "go1.27.5"; \
    mkdir -p /out; \
    go mod download -json github.com/tianon/gosu@6456aaa0f3c854d199d0f037f068eb97515b7513 > /out/gosu-module.json; \
    grep -F '"Version": "v0.0.0-20250923190938-6456aaa0f3c8"' /out/gosu-module.json; \
    grep -F '"Sum": "h1:HIpXk5mGBQGfOqcaBbRT4Vnss8NPICnMGlD5xTlPBdQ="' /out/gosu-module.json; \
    grep -F '"GoModSum": "h1:SwhRwWsO6iqXZN9CpIaU9CnOrUqpWDINW16KaaSqnrU="' /out/gosu-module.json; \
    go install github.com/tianon/gosu@6456aaa0f3c854d199d0f037f068eb97515b7513; \
    go version -m /out/gosu > /out/gosu-build-info.txt; \
    grep -F 'go1.27.5' /out/gosu-build-info.txt; \
    grep -F 'v0.0.0-20250923190938-6456aaa0f3c8' /out/gosu-build-info.txt; \
    grep -F 'h1:HIpXk5mGBQGfOqcaBbRT4Vnss8NPICnMGlD5xTlPBdQ=' /out/gosu-build-info.txt; \
    grep -F 'CGO_ENABLED=0' /out/gosu-build-info.txt; \
    /out/gosu --version | grep -F '1.19 (go1.27.5'
FROM ${RUNTIME_IMAGE} AS runtime
ARG BUILD_IMAGE
ARG RUNTIME_IMAGE
LABEL spark.gosu.source="https://github.com/tianon/gosu" \
      spark.gosu.commit="6456aaa0f3c854d199d0f037f068eb97515b7513" \
      spark.gosu.builder="${BUILD_IMAGE}" \
      spark.postgres.base="${RUNTIME_IMAGE}"
RUN set -eux; test "$(command -v gosu)" = /usr/local/bin/gosu; apk upgrade --no-cache
COPY --from=builder --chown=0:0 --chmod=0755 /out/gosu /usr/local/bin/gosu
COPY --from=builder /out/gosu-build-info.txt /usr/local/share/spark/gosu-build-info.txt
RUN set -eux; \
    test "$(stat -c '%u:%g:%a' /usr/local/bin/gosu)" = '0:0:755'; \
    gosu --version | grep -F '1.19 (go1.27.5'; \
    test "$(gosu postgres id -u)" = "$(id -u postgres)"
