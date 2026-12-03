# Production readiness

What remains before ApplyTally takes real money, ordered by risk. Items marked **blocker** should land before launch.

## Launch blockers

1. **Legal pages (blocker).** Stripe and the Chrome Web Store both expect Terms of Service, a privacy policy reviewed by counsel, and a refund policy. `/privacy/` is an accurate data notice, not a legal policy. It also needs a real support address.
2. **Chrome Web Store listing (blocker).** Build with `APPLYTALLY_STORE_BUILD=1`. Fill in the privacy-practices form, which covers personal data, form autofill, and why `identity`, `scripting` and `activeTab` are needed. Put the store ID in `extension_origins` and the install page link (`site/src/information.tsx`).
3. **Retention decisions (blocker under GDPR/CCPA).** Account export and deletion are implemented (`/v1/account/export`, `/v1/account/delete`). Counsel must still set how long `usage` totals (tax records) and `tombstones` (keyed email fingerprints that stop free-tier resets) are kept, and add a scheduled purge.
4. **Sales tax and VAT.** Usage invoices go to buyers in many jurisdictions. Turn on Stripe Tax, or move to a merchant of record.
5. **Stripe's minimum charge.** Stripe cannot charge cards for very small amounts (USD $0.50 at the time of writing). Before launch, confirm in test mode how Stripe handles a sub-minimum monthly invoice for this account. Then decide whether to carry small balances forward or waive them.
6. **Free-tier farming.** Each email gets 30 free applications per account month from signup. Sign-in emails are now limited per client IP (`signins_per_ip_hour`, default 20), and deleting an account no longer resets the allowance. Still add Cloudflare Turnstile or reCAPTCHA Enterprise to `/v1/auth/email/start`, block disposable domains, and consider requiring Google sign-in or a card for the free tier. If an HTTPS load balancer is put in front of Cloud Run, revisit `clientIP` (it trusts the last `X-Forwarded-For` hop).
7. **Email deliverability.** Verify the Telnyx sending domain with SPF, DKIM and DMARC. Telnyx lists its Email API as beta, so keep a second provider ready behind the `mailer` interface.

## Billing correctness

- **Client-reported autofill.** The extension reports a billable autofill before writing to the page, so a modified client could skip it. To close the gap, have the service issue a signed, single-use fill ticket when the autofill review is generated, and require it in `/v1/applications`. Or bill when the review DOCX is generated.
- **Charge timing.** A charge is recorded when you approve. If filling then fails, the job is still counted, though retries are free. Consider a reserve-then-confirm flow.
- **Reconciliation.** Run a nightly job that compares `usage` documents with Stripe invoices and alerts on drift, and a dashboard for monthly revenue and invoices that fail to close.
- **Webhooks.** Store processed `event.id`s to make replay explicit. Handle `customer.deleted` and card expiry with dunning emails (Stripe Smart Retries).
- **Promo counter.** One Firestore document handles roughly one write per second. Shard it if a code is shared widely.

## Reliability and operations

- **CI/CD.** Use GitHub Actions with Workload Identity Federation (no JSON keys). Run lint, Go race tests, the browser suite, `terraform plan` on PRs, and image build and deploy on `main`. Add branch protection and Dependabot or Renovate.
- **Staging.** Use a separate GCP project with Stripe test mode and a Telnyx sandbox, and promote images by digest.
- **Observability.** Use structured JSON logs (`log/slog`) with Cloud Trace IDs. Alert on 5xx rate, p95 latency, scheduler failures, webhook failures and provider error rate. Add an SLO on `/v1/analyze`.
- **Provider resilience.** Add retries with jitter and a circuit breaker for OpenAI and Jev, and track per-user provider spend. Daily quotas exist; add a monthly per-user cost ceiling.
- **Backups.** PITR is on. Also schedule weekly Firestore exports to a locked GCS bucket, and rehearse a restore.
- **Integration tests.** Test `store_firestore.go` against the Firestore emulator, and run a Stripe test-mode end-to-end with `stripe listen`.
- **State and secrets.** Version and restrict the Terraform state bucket, because it holds the generated session key. Move the session key into Secret Manager with versioned rotation if a state compromise is in scope.
- **Org policy.** The API needs `allUsers` invoker. If your organization enforces Domain Restricted Sharing, add a project exception or front the API with an HTTPS load balancer.
- **Custom domains.** Map `api.` and the apex domain through Firebase Hosting and a Cloud Run domain mapping or load balancer, then update `api_url` and `site_url`.

## Product and site

- **Résumé library growth.** Every fit check below 70% coverage saves a tailored copy. When the 12-version library is full the oldest tailored copy is replaced, so heavy users keep only their 12 most recent. Consider asking before saving, or keeping tailored copies per application instead.
- **Dedupe merges same-title roles.** Two different openings with the same employer, title and location (for example separate requisitions) count as one application. That favours the customer, but a modified client can also send matching titles to avoid charges; the signed fill ticket above closes this.

- Replace the synthetic example in the site's first viewport with a real recording of the extension once the UI is final. Add social cards, a sitemap and robots.txt, and privacy-friendly analytics (no cookies).
- Run an accessibility audit with a screen reader through sign-in, approval and the fee estimator.
