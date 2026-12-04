# Deploying ApplyTally on Google Cloud

The hosted stack is serverless and scales to zero:

| Piece | Service |
| --- | --- |
| API (`backend/`, `APPLYTALLY_MODE=cloud`) | Cloud Run v2, container from Artifact Registry |
| Accounts, applications, usage, promo counter | Firestore (native mode, PITR on, TTL on codes and quotas) |
| Provider keys, session key, promo code | Secret Manager |
| Monthly invoicing | Cloud Scheduler → `POST /internal/billing/close` with a Google-signed OIDC token |
| Bill reminders | Cloud Scheduler daily at 16:00 UTC → `POST /internal/billing/remind`; emails go out on the two days before the 1st |
| Website (`site/`) | Firebase Hosting |
| Payments | Stripe Payment Element embedded on the website (cards, Google Pay, Apple Pay), PaymentIntents for credits, SetupIntents and monthly invoices |
| Sign-in codes | Telnyx Email API |
| Uptime and budget alerts | Cloud Monitoring, Cloud Billing budget |

## One-time setup

1. Create a project with billing, then create a state bucket:
   `gcloud storage buckets create gs://<project>-tfstate --location=us --uniform-bucket-level-access`
   and turn on object versioning for it.
2. Copy `infra/terraform/terraform.tfvars.example` to `terraform.tfvars` and fill it in.
3. `cd infra/terraform`, `terraform init -backend-config="bucket=<project>-tfstate"`, then `terraform apply` **without** `image`. This creates the APIs, registry, Firestore, service accounts, Firebase Hosting site and empty secrets.
4. Add the secret values. They are added outside Terraform so they never reach state:

   ```powershell
   "sk-..."        | gcloud secrets versions add applytally-openai-api-key --data-file=-
   "..."           | gcloud secrets versions add applytally-jev-api-key --data-file=-
   "KEY..."        | gcloud secrets versions add applytally-telnyx-api-key --data-file=-
   "sk_live_..."   | gcloud secrets versions add applytally-stripe-secret-key --data-file=-
   "whsec_..."     | gcloud secrets versions add applytally-stripe-webhook-secret --data-file=-
   ```

5. **Telnyx:** verify your sending domain for the `telnyx_from` address. Trial accounts can only email the account owner.
6. **Google sign-in:** create an OAuth *Web application* client (Google Cloud console › APIs & Services › Credentials) with the scopes `openid` and `email`, then set `google_client_id`. Authorized redirect URIs:
   - `https://applytally.app/auth/google/` (website)
   - `https://<chrome-web-store-id>.chromiumapp.org/` (extension, after the first store upload)

   Authorized JavaScript origin: `https://applytally.app`. The website and the extension both use the redirect flow with a nonce; no Google script is loaded on the site.
7. **Stripe:** create the catalog once per account with `npm run stripe:setup`. Besides the products, it registers `applytally.app` as a payment method domain (Google Pay and Apple Pay need it) and creates the *ApplyTally cards* payment method configuration, which limits the payment form to card, Google Pay and Apple Pay; add methods there later. It reads `STRIPE_SECRET_KEY` (pass `-- --live` for a live key), creates the *ApplyTally credits* product with $5, $10 and $20 prices and the *ApplyTally monthly usage* product, found later by lookup key, and is safe to rerun. Set `stripe_publishable_key`. Add a webhook endpoint at the `stripe_webhook_url` output for `payment_intent.succeeded`, `setup_intent.succeeded`, `invoice.paid` and `invoice.payment_failed`. Payment happens on the website's own account page with Stripe's embedded Payment Element; Stripe Checkout and the Customer Portal are not used. To offer more payment methods later, add them to `allowedMethods` in `scripts/stripe-setup.mjs` and rerun it.

## Every release

```powershell
npm ci
./scripts/deploy.ps1 -Project <project>
```

The script builds and pushes `api:<git-sha>` and applies Terraform with that image. It builds the React website into `dist/site` and publishes it to Firebase Hosting, using the same API origin in the bundle and Content Security Policy.

Build the Chrome Web Store package against the hosted API:

```powershell
$env:APPLYTALLY_API_BASE="https://<api-url>"; $env:APPLYTALLY_STORE_BUILD="1"; npm run build
```

Add the store's `chrome-extension://<id>` origin to `extension_origins`. For an alternate website host, set `APPLYTALLY_SITE_URL` during the extension build to match the deployed `site_url` so that tab can request its website session.

## Pricing and the promo code

Pricing defaults are in `backend/billing.go`: 30 free applications per account month from signup, then 5¢ per autofilled job or 15¢ when the résumé was tailored, capped at $20 per calendar month (UTC). You can override them with `APPLYTALLY_FREE_APPLICATIONS`, `APPLYTALLY_AUTOFILL_CENTS`, `APPLYTALLY_TAILORED_CENTS` and `APPLYTALLY_MONTHLY_CAP_CENTS`. Existing accounts backfill from their distinct applications in the active allowance period using the Firestore index on `userId`, `primary` and `created`.

The `applytally-promo` secret sets the code and its redemption limit. The first users to redeem it receive unlimited free autofill and tailored résumés on their accounts. The API rereads the secret every minute.

```powershell
'{"code":"LAUNCH","limit":100}' | gcloud secrets versions add applytally-promo --data-file=-
```

To close the code, add a version with `"limit": 0`. Raising `limit` reopens it for more people. Redemptions are counted in Firestore (`promos/<hash>`), and each account can redeem one code. Changing or closing a code preserves existing redemptions. Older secret versions may still contain `freeApplications`. The API ignores that field.

## Logo in email inboxes

Sign-in emails show the logo in the message itself ([site/email-logo.png](../site/email-logo.png), loaded from `APPLYTALLY_SITE_URL`). The round picture beside the sender's name is separate: inboxes take it from BIMI, not from the email.

1. **DMARC at enforcement.** SPF and DKIM must pass for the Telnyx sending domain, and the domain needs `_dmarc` with `p=quarantine` or `p=reject` (not `p=none`).
2. **BIMI record.** Publish the logo, which is deployed with the site as [site/bimi.svg](../site/bimi.svg) in the SVG Tiny PS format BIMI requires:
   ```
   default._bimi.applytally.app  TXT  "v=BIMI1; l=https://applytally.app/bimi.svg; a="
   ```
   Yahoo and some other providers show the logo with this alone.
3. **Gmail and Apple Mail** also need a Verified Mark Certificate (requires a registered trademark) or a Common Mark Certificate (requires the logo in public use for a year), bought yearly from DigiCert or Entrust. Put the certificate's PEM URL in `a=`.
