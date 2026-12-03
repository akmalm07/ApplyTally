# 0002 · Hosted serverless service with accounts and usage billing

Supersedes the loopback-only part of [0001](0001-extension-local-service.md) for released builds. Local mode still exists for development and tests.

Paid usage requires a counted, per-person ledger that the applicant cannot reset by reinstalling, so the Go service now also runs on Cloud Run with `APPLYTALLY_MODE=cloud`. Firestore stores accounts, applications, monthly usage and the promo counter. The applicant's profile, vectors and résumé library stay in extension storage, as before. The service stores only what billing needs: email, plus each counted job's title, employer, location, link, tier and charge.

- **Sign-in:** a Google ID token is verified against Google's keys, with audience and nonce checked, or a six-digit email code sent through Telnyx (hashed, 10-minute expiry, 5 attempts, one every 30 seconds and 5 per hour). Both issue an HMAC-signed 30-day session. An epoch on the user record supports sign-out everywhere.
- **Pricing:** an application is a job, keyed by its canonical URL and by employer, title and location. Each account gets 30 free applications per month from signup, plus any one-time promo bonus. After that, autofill costs 5¢ and a tailored résumé 15¢. An upgrade charges the difference and a repeat charges nothing. Charges stop at $20 per UTC calendar month. All of this runs in a single Firestore transaction.
- **Payments:** Stripe Checkout in setup mode saves a card. A monthly Cloud Scheduler job, authenticated with a Google OIDC token, creates one invoice item and one invoice per account with idempotency keys. Webhooks mark cards ready and invoices failed or paid.
- **Promo:** `{code, limit, freeApplications}` lives in Secret Manager and is reread every minute. A transactional counter admits only the first `limit` redeemers, and each account can redeem one code.

Rejected: Stripe metered prices, which cannot express per-job dedupe and upgrades without mirroring our ledger; Firebase Auth, an extra SDK and console dependency for two simple flows; and a VM or GKE, which don't scale to zero.

Trust boundary: autofill happens in the page, so the extension reports billable autofills before filling. A modified client could skip reporting autofills. Tailored résumés are only produced and downloaded through the service, which limits the exposure.
