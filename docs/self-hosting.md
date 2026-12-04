# Self-hosting with Docker Compose

This runs ApplyTally on one Linux server and one domain: the API, nginx (the website, with the API under `/v1/`, and HTTPS) and certbot (Let's Encrypt). It replaces the Google Cloud pieces: data is kept on a Docker volume instead of Firestore, monthly invoices run inside the API instead of Cloud Scheduler, and the promo code is a file instead of a Secret Manager secret.

| Service | Image | Role |
|---|---|---|
| `api` | `applytally-api`, about 35 MB, distroless, non-root, read-only | The Go API on port 8080, reachable only through nginx |
| `web` | `applytally-web`, nginx on Alpine | The website at `https://SITE_DOMAIN/` and the API at `https://SITE_DOMAIN/v1/`, ports 80 and 443 |
| `certbot` | `certbot/certbot` | Issues the certificate and renews it twice a day |

## Requirements

- Docker Engine 24 or later with the Compose plugin.
- DNS A (and AAAA, if the server has IPv6) records for `SITE_DOMAIN` pointing at the server.
- Ports 80 and 443 open. Port 80 must stay open for certificate renewals.

## First start

```sh
git clone https://github.com/akmalm07/ApplyTally.git && cd ApplyTally
git switch deployment/server
cd deploy
cp .env.example .env            # fill it in; SESSION_SIGNING_KEY: openssl rand -hex 32
docker compose up -d --build
docker compose logs -f certbot  # wait for "Successfully received certificate"
```

Until the certificate is issued, nginx serves a temporary self-signed one, so browsers warn for a minute or two. nginx switches to the real certificate within five minutes of certbot getting it, without a restart. To try the setup without using up Let's Encrypt's rate limits, set `LETSENCRYPT_STAGING=1` first, then delete the `applytally_letsencrypt` volume and set it back to `0`.

## A server that already runs nginx, Apache or Caddy

If another web server already owns ports 80 and 443 (for other sites), `web` cannot start: Docker reports `failed to set up container networking`. Let that server keep the ports and HTTPS, and forward applytally.app to this stack:

1. In `deploy/.env` add:
   ```
   COMPOSE_FILE=compose.yaml:compose.proxy.yaml
   PROXY_PORT=8090
   ```
   `web` then listens only on `127.0.0.1:8090`, and certbot does not run.
2. `docker compose up -d --build`
3. Copy [host-nginx/applytally.conf](../deploy/host-nginx/applytally.conf) to `/etc/nginx/sites-available/`, link it into `sites-enabled`, run `nginx -t && systemctl reload nginx`, then `certbot --nginx -d applytally.app` for HTTPS. For Apache or Caddy, proxy the domain to `http://127.0.0.1:8090` and pass `X-Forwarded-For` and `X-Forwarded-Proto`.

Visitors' addresses come from the host server's `X-Forwarded-For`, so rate limits and the API still see each visitor rather than the host.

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

**Monthly invoices.** On the 1st of each month from 06:00 UTC, and hourly until the 3rd, the API invoices the previous month's card usage. Invoiced months are skipped, so restarts and retries do not bill twice. On the two days before the 1st, from 16:00 UTC, it also emails each account with card charges its bill so far; each reminder is sent once. Receipts for credit purchases and paid monthly bills go out as they happen, through Telnyx. The Cloud Scheduler endpoints under `/internal/` are blocked at nginx.

**Paths.** `/v1/` goes to the API and everything else is the website; the two share no paths. API responses keep their own headers, without the website's Content-Security-Policy or caching.

**Limits.** nginx allows 20 API requests a second per address (bursts of 40) and 10 sign-in code requests a minute; the API adds its own per-account and per-address limits. If the server sits behind another proxy or a CDN such as Cloudflare, configure nginx's `real_ip` module so these limits see visitors' addresses, not the proxy's.

## Verified

On 2026-12-04 the stack was built and run with synthetic settings and a self-signed certificate. On 2026-12-04 the single-domain layout was retested the same way: the API answered under `/v1/` on the site's domain with its own headers, and the site's bundle called the same origin. Checked through nginx: the site served with its security headers and gzip, clean URLs redirected, HTML not cached and hashed bundles cached for a year, the API proxied, `/internal/` blocked, unknown host names dropped, HTTP redirected to HTTPS, both health checks passing, and data surviving an API restart with a clean shutdown. The proxy mode was run the same way: `web` published only on `127.0.0.1:8090`, ports 80 and 443 left free, certbot not started, site and API served, and the forwarded visitor address used. Not verified: a real Let's Encrypt certificate and renewal, and payments or sign-in emails through this stack.
