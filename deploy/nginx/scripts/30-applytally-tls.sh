#!/bin/sh
# Points nginx at the Let's Encrypt certificate when certbot has issued it,
# and at a temporary self-signed one until then, so nginx can start before
# the first certificate exists. A background loop reloads nginx when the
# certificate is issued or renewed.
set -eu
live=/etc/letsencrypt/live/applytally
self=/etc/nginx/tls/self

choose() {
  if [ -s "$live/fullchain.pem" ] && [ -s "$live/privkey.pem" ]; then
    cert="$live/fullchain.pem" key="$live/privkey.pem"
  else
    if [ ! -s "$self/cert.pem" ]; then
      mkdir -p "$self"
      openssl req -x509 -nodes -newkey rsa:2048 -days 30 -subj "/CN=${SITE_DOMAIN:-localhost}" \
        -keyout "$self/key.pem" -out "$self/cert.pem" 2>/dev/null
    fi
    cert="$self/cert.pem" key="$self/key.pem"
  fi
  cat > /etc/nginx/tls/current.conf <<CONF
ssl_certificate $cert;
ssl_certificate_key $key;
ssl_protocols TLSv1.2 TLSv1.3;
ssl_prefer_server_ciphers off;
ssl_session_cache shared:TLS:10m;
ssl_session_timeout 1d;
ssl_session_tickets off;
CONF
}

fingerprint() {
  cat "$live/fullchain.pem" 2>/dev/null | md5sum | cut -d' ' -f1
}

choose
echo "applytally: TLS certificate $cert"
(
  seen=$(fingerprint)
  while sleep 300; do
    now=$(fingerprint)
    if [ "$now" != "$seen" ]; then
      seen=$now
      choose
      nginx -s reload && echo "applytally: reloaded with $cert"
    fi
  done
) &
