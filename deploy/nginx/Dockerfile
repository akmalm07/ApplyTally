# nginx in front of ApplyTally: serves the website and proxies the API, with
# TLS from Let's Encrypt (see deploy/compose.yaml).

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

FROM nginx:1.27-alpine
RUN apk add --no-cache openssl \
 && rm /etc/nginx/conf.d/default.conf \
 && mkdir -p /var/www/certbot /etc/nginx/tls
COPY --from=site /src/dist/site /usr/share/nginx/html
COPY deploy/nginx/nginx.conf /etc/nginx/nginx.conf
COPY deploy/nginx/templates /etc/nginx/templates
COPY --chmod=755 deploy/nginx/scripts/ /docker-entrypoint.d/
