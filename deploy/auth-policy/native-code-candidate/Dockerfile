# Candidate-only build from pinned, patched source.
ARG BUILD_IMAGE=golang:1.27.5-alpine3.24
ARG RUNTIME_IMAGE=supabase/gotrue:v2.200.0
FROM ${BUILD_IMAGE} AS build
ARG GOPROXY=https://proxy.golang.org,direct
ENV GO111MODULE=on CGO_ENABLED=0 GOOS=linux GOPROXY=${GOPROXY}
RUN apk add --no-cache make git
WORKDIR /go/src/github.com/supabase/auth
COPY ./Makefile ./go.* ./
COPY ./internal/forks/godotenv ./internal/forks/godotenv
RUN make deps
COPY . .
RUN go test ./internal/api -run '^TestSpark(CommonPasswordList|NativePasswordCode)' -count=1
RUN RELEASE_VERSION=2.200.0-spark-native-code-candidate make build
FROM ${RUNTIME_IMAGE}
COPY --from=build /go/src/github.com/supabase/auth/auth /usr/local/bin/auth
