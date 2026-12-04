#!/bin/sh
# Issues one Let's Encrypt certificate for the site and API names through
# nginx's port-80 challenge directory, then renews it twice a day. nginx
# picks up a new certificate within five minutes.
set -u
trap 'exit 0' TERM INT
: "${SITE_DOMAIN:?set SITE_DOMAIN in deploy/.env}"
: "${API_DOMAIN:?set API_DOMAIN in deploy/.env}"
: "${LETSENCRYPT_EMAIL:?set LETSENCRYPT_EMAIL in deploy/.env}"
staging=""
[ "${LETSENCRYPT_STAGING:-0}" = "1" ] && staging="--staging"

until [ -s /etc/letsencrypt/live/applytally/fullchain.pem ]; do
  certbot certonly --webroot -w /var/www/certbot --cert-name applytally \
    -d "$SITE_DOMAIN" -d "$API_DOMAIN" --email "$LETSENCRYPT_EMAIL" \
    --agree-tos --no-eff-email --non-interactive $staging && break
  echo "certbot: issuing failed; check DNS and port 80, retrying in 10 minutes"
  sleep 600 & wait $!
done
while :; do
  certbot renew --quiet --webroot -w /var/www/certbot
  sleep 43200 & wait $!
done
