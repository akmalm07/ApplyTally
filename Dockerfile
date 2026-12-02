# Hosted ApplyTally API for Cloud Run.
FROM golang:1.26 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY backend ./backend
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/applytally ./backend

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/applytally /applytally
ENV APPLYTALLY_MODE=cloud
USER nonroot:nonroot
ENTRYPOINT ["/applytally"]
