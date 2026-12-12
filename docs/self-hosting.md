# Self-hosting with Docker Compose

This runs ApplyTally on one Linux server and one domain: the API and Caddy (the website, with the API under `/v1/`, and HTTPS with a Let's Encrypt certificate that Caddy gets and renews itself). It replaces the Google Cloud pieces: data is kept on a Docker volume instead of Firestore, monthly invoices run inside the API instead of Cloud Scheduler, and the promo code is a file instead of a Secret Manager secret.

| Service | Image | Role |
|---|---|---|
| `api` | `applytally-api`, about 35 MB, distroless, non-root, read-only | The Go API on port 8080, reachable only through Caddy |
| `web` | `applytally-web`, Caddy 2.10 on Alpine with the rate-limit module | The website at `https://SITE_DOMAIN/` and the API at `https://SITE_DOMAIN/v1/`, ports 80 and 443 (TCP, and UDP for HTTP/3); certificates in the `applytally_caddy-data` volume |

## Requirements

- Docker Engine 24 or later with the Compose plugin.
- DNS A (and AAAA, if the server has IPv6) records for `SITE_DOMAIN` pointing at the server.
- Ports 80 and 443 open (443/udp too, for HTTP/3). Caddy answers Let's Encrypt on port 80 or 443.

## First start

```sh
git clone https://github.com/akmalm07/ApplyTally.git && cd ApplyTally
git switch deployment/server
cd deploy
cp .env.example .env            # fill it in; SESSION_SIGNING_KEY: openssl rand -hex 32
docker compose up -d --build
docker compose logs -f web      # wait for "certificate obtained successfully"
```

Caddy requests the certificate as soon as it starts, once DNS points at the server, and renews it about a month before it expires, without a restart. To try the setup without using up Let's Encrypt's rate limits, set `ACME_CA=https://acme-staging-v02.api.letsencrypt.org/directory` first, then remove that line, delete the `applytally_caddy-data` volume and run `docker compose up -d` again.

## A server that already runs nginx, Apache or Caddy

If another web server already owns ports 80 and 443 (for other sites), `web` cannot start: Docker reports `failed to set up container networking`. Let that server keep the ports and HTTPS, and forward applytally.app to this stack:

1. In `deploy/.env` add:
   ```
   COMPOSE_FILE=compose.yaml:compose.proxy.yaml
   PROXY_PORT=8090
   ```
   `web` then serves plain HTTP only on `127.0.0.1:8090` and requests no certificates.
2. `docker compose up -d --build`
3. For a host Caddy, add the block in [host-caddy/Caddyfile](../deploy/host-caddy/Caddyfile) to `/etc/caddy/Caddyfile` and run `systemctl reload caddy`; Caddy gets the certificate. For nginx or Apache, proxy the domain to `http://127.0.0.1:8090` with HTTPS and pass `X-Forwarded-For` and `X-Forwarded-Proto` (the same file has an nginx example). On Linux, separate the two Compose files with `:` as above; Compose on Windows uses `;`.

Visitors' addresses come from the host server's `X-Forwarded-For`, trusted only from private addresses, so rate limits and the API still see each visitor rather than the host.

## After the first start

- **Stripe:** add a webhook endpoint at `https://<SITE_DOMAIN>/v1/billing/webhook` with `payment_intent.succeeded`, `setup_intent.succeeded`, `invoice.paid` and `invoice.payment_failed`, put its signing secret in `STRIPE_WEBHOOK_SECRET`, run `npm run stripe:setup -- --live --domain=<SITE_DOMAIN>` once, then `docker compose up -d`.
- **Google sign-in:** add `https://<SITE_DOMAIN>/auth/google/` to the OAuth client's redirect URIs and `https://<SITE_DOMAIN>` to its JavaScript origins. Only `GOOGLE_CLIENT_ID` is needed; the server never uses the client secret.
- **Extension:** build the store package for the domain with `$env:APPLYTALLY_API_BASE = "https://<SITE_DOMAIN>"; $env:APPLYTALLY_SITE_URL = "https://<SITE_DOMAIN>"; npm run package`, and list its `chrome-extension://<id>` origin in `APPLYTALLY_ALLOWED_ORIGINS`.
- **Promo code:** create `deploy/config/promo.json` like [promo.json.example](../deploy/config/promo.json.example). The API rereads it every minute; no file means no promo code.

## Operating it

| Task | Command (in `deploy/`) |
|---|---|
| Update to the latest code | `git pull && docker compose up -d --build` |
| Change settings in `.env` | `docker compose up -d` |
| Logs | `docker compose logs -f api` |
| Status | `docker compose ps` |
| Back up data | `docker compose stop api && docker run --rm -v applytally_data:/data -v "$PWD":/backup alpine tar czf /backup/applytally-data.tgz -C /data . && docker compose start api` |
| Restore data | stop `api`, extract the archive into the `applytally_data` volume the same way, start `api` |

**Data.** The API keeps everything in the `applytally_data` volume: `snapshot.json` plus `journal.jsonl`. Each change is written to the journal and synced to disk before the API answers, and on every start the journal is folded into a new snapshot. Run exactly one `api` container against the volume. Take backups regularly; the volume is the only copy of accounts, usage and purchases.

**Monthly invoices.** On the 1st of each month from 06:00 UTC, and hourly until the 3rd, the API invoices the previous month's card usage. Invoiced months are skipped, so restarts and retries do not bill twice. On the two days before the 1st, from 16:00 UTC, it also emails each account with card charges its bill so far; each reminder is sent once. Receipts for credit purchases and paid monthly bills go out as they happen, through Telnyx. The Cloud Scheduler endpoints under `/internal/` are blocked at Caddy.

**Paths.** `/v1/` goes to the API and everything else is the website; the two share no paths. API responses keep their own headers, without the website's Content-Security-Policy or caching.

**Limits.** Caddy allows 40 API requests per address in any 2 seconds and 10 sign-in code requests a minute, answering 429 beyond that; the API adds its own per-account and per-address limits. If the server sits behind another proxy or a CDN such as Cloudflare, add its addresses to `trusted_proxies` in [Caddyfile](../deploy/caddy/Caddyfile) so these limits see visitors' addresses, not the proxy's.

## Verified

On 2026-12-04 the stack was built and run with synthetic settings and a self-signed certificate. On 2026-12-04 the single-domain layout was retested the same way: the API answered under `/v1/` on the site's domain with its own headers, and the site's bundle called the same origin. Checked through nginx: the site served with its security headers and gzip, clean URLs redirected, HTML not cached and hashed bundles cached for a year, the API proxied, `/internal/` blocked, unknown host names dropped, HTTP redirected to HTTPS, both health checks passing, and data surviving an API restart with a clean shutdown. The proxy mode was run the same way: `web` published only on `127.0.0.1:8090`, ports 80 and 443 left free, certbot not started, site and API served, and the forwarded visitor address used. Not verified: a real Let's Encrypt certificate and renewal, and payments or sign-in emails through this stack.

On 2026-12-11 nginx and certbot were replaced by Caddy and the stack was run again with synthetic settings, using Caddy's own local certificate for `localhost`. Both Caddyfiles validate during the image build. Checked through Caddy: HTTP redirected to HTTPS; pages served with the security headers and `no-cache`, hashed bundles cached for a year and gzip-compressed, fonts with CORS, other files cached for a week; clean URLs and the site's 404 page; `/internal/` blocked; unknown host names refused during the TLS handshake; the API proxied with its own headers; the 11th sign-in request in a minute answered 429; both health checks passing. Proxy mode: published only on `127.0.0.1`, no certificate requests, site and API served, and the visitor address taken from `X-Forwarded-For`. Not verified: a real Let's Encrypt certificate and renewal.
