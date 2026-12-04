# ApplyTally API. Runs on Cloud Run (Firestore) or on your own server with
# Docker Compose (APPLYTALLY_DATA_DIR on a volume); see docs/self-hosting.md.
FROM golang:1.26 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY backend ./backend
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/applytally ./backend \
 && mkdir -p /out/data

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/applytally /applytally
# The data directory belongs to the nonroot user so a fresh volume is writable.
COPY --from=build --chown=nonroot:nonroot /out/data /data
ENV APPLYTALLY_MODE=cloud PORT=8080
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/applytally"]
