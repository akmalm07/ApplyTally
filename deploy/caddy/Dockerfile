# Caddy in front of ApplyTally: serves the website, proxies the API, and gets
# and renews its own HTTPS certificate (see deploy/compose.yaml).

# The React site is rendered to static pages; the API origin is built in.
FROM node:22-alpine AS site
ARG API_ORIGIN
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY scripts/build-site.mjs scripts/
COPY extension/src extension/src
COPY site site
RUN test -n "$API_ORIGIN" && node scripts/build-site.mjs "$API_ORIGIN"

# Caddy with per-address rate limits, which its standard build lacks.
FROM caddy:2.10-builder-alpine AS caddy
RUN xcaddy build --with github.com/mholt/caddy-ratelimit

FROM caddy:2.10-alpine
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY --from=site /src/dist/site /srv
COPY deploy/caddy/Caddyfile deploy/caddy/Caddyfile.proxy deploy/caddy/site.caddy /etc/caddy/
RUN SITE_DOMAIN=example.com caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile \
 && caddy validate --config /etc/caddy/Caddyfile.proxy --adapter caddyfile
