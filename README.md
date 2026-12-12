# ApplyTally

A React and TypeScript Chromium extension and a Go service for matching your profile to a job, tailoring a résumé, and filling the application fields you approve. The service runs locally for development and on Google Cloud Run for released builds. The React website is in [site/](site/). Deployment is described in [docs/deploy.md](docs/deploy.md).

## Run locally

Requirements are Go 1.26 or later, Node.js 22 or later, and Chromium 126 or later.

1. Run `npm ci` and `npm run build`.
2. Put fresh provider keys in the backend-only `.env` using [.env.example](.env.example) as a template. Set `OPENAI_API_KEY` and the TypeSafe direct API credential in `JEV_API_KEY`. Model names can be overridden in the same file.
3. Run `go run ./backend` from the repository root. The server binds to `127.0.0.1:3210`. Its health endpoint is `http://127.0.0.1:3210/healthz`.
4. Open Chrome's extensions page, turn on **Developer mode**, select **Load unpacked**, and choose `dist/extension`. Pin ApplyTally if you want it visible in the toolbar.
5. Open ApplyTally and save your profile. Add entries manually, import your public GitHub repositories, or import `Positions.csv`, `Education.csv`, `Projects.csv`, and `Certifications.csv` from your [LinkedIn export](https://www.linkedin.com/help/linkedin/answer/a1339364/down-your-account-data).

## Apply from a job page

Use **Edit profile** in the Job view to update contact details or add experience and skills manually. **AI résumé autofill** accepts pasted text, TXT, or DOCX and sends résumé text to OpenAI. Select the suggested details you want to add to the draft, edit them as needed, then save.

Open **Résumés → Add résumé version** to import several named versions. Review the extracted entries and choose **Save as résumé version**. The library keeps each original available for download. Job checks compare saved versions with BM25 and embeddings. If the best version covers less than 70% of the weighted requirements and the saved evidence supports an edit, ApplyTally saves a tailored copy in the library. You can preview or download it before using application autofill.

Open a single job posting and click ApplyTally in the toolbar. Choose **Check fit**, review the score and related profile evidence, then select **Continue to résumé**. You can filter, add or remove entries, preview the document, and download the editable DOCX.

**Review autofill** previews exactly what will be written. After **Approve & fill**, the extension fills recognized blank contact fields and attaches the résumé if it finds a supported DOCX upload on the same page. You can edit the result and submit it yourself. Custom widgets, embedded or separate application pages, and PDF-only uploads can be completed manually with the downloaded résumé.

## Hosted mode, accounts and pricing

Released builds use `APPLYTALLY_API_BASE=https://<api> npm run build`. In hosted mode the extension asks you to sign in with Google or an emailed code. **Account** shows your free applications, this month's charges, card status, a promo code field and your counted applications. Each account gets 30 free applications per month from its signup date. The Account view shows the next renewal. After that, each job costs 5¢ to autofill or 15¢ with a tailored résumé, and the same job is never charged twice. Charges stop at $20 a month. Payments run through Stripe. To stop future card billing, select **Remove card** on the website account page after pending charges are invoiced and any past-due bill is paid. Redeem a promo code on either Account page for unlimited free autofill and tailored résumés. The extension opens website payment settings already signed in. The promo code and the number of people who may redeem it are set in the `applytally-promo` cloud secret (see [docs/deploy.md](docs/deploy.md)). **Account › Your data** downloads or deletes the account.

To use the extension as a signed-in customer on your own machine, run the hosted development server. It uses the provider keys in `.env`, keeps accounts in memory and fakes Stripe unless `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` are set in `.env`, in which case the website's payments run against that Stripe account. Use test keys (`sk_test_`, `pk_test_`) here: with live keys, payments made locally charge real cards:

```powershell
docker run --rm -p 127.0.0.1:3210:3210 -v "${PWD}:/src" -w /src -e APPLYTALLY_DEV_HOSTED=1 -e APPLYTALLY_FIXTURE_LISTEN=0.0.0.0:3210 golang:1.26 go test ./backend -run TestHostedDevServer -v -timeout 0
```

Read the emailed code from `http://127.0.0.1:3210/test/code?email=<address>`. `http://127.0.0.1:3210/test/user?email=<address>&card=1` stands in for adding a card; `applications=30`, `pastDue=1` and `monthCents=1995` set up the other billing states. The promo code is `EARLY`.

Run `npm run stripe:setup` once to create the ApplyTally products and prices in your Stripe sandbox. To try Google sign-in locally, create an OAuth *Web application* client, put its ID in `.env` as `GOOGLE_CLIENT_ID`, and add these authorized redirect URIs: `http://localhost:4173/auth/google/` and `http://127.0.0.1:4173/auth/google/` (website preview), and `https://gafjfjemejpobbmdbjofmkcajknkcefc.chromiumapp.org/` (the unpacked extension, whose ID is fixed by the manifest key). Add `http://localhost:4173` and `http://127.0.0.1:4173` as authorized JavaScript origins. Preview the website at the same time by running `npm run build:site`, then `npx http-server dist/site -p 4173 --cors`. Register or log in at `http://127.0.0.1:4173/register/`, then buy credits or save a card at `/account/` with [Stripe test cards](https://docs.stripe.com/testing) such as `4242 4242 4242 4242`.

## Data handling

ApplyTally stores the profile and its OpenAI embeddings in the current browser's extension storage. Unsaved profile changes and job analysis stay in the browser session. **Clear profile** deletes the saved profile, draft, and current review. The backend does its work in memory. OpenAI receives evidence for indexing and job text for normalization or query embeddings. TypeSafe Jev receives normalized requirements and shortlisted evidence for scoring. Review provider policies before saving personal information in evidence text.

Autofill is bound to the active tab, URL, document, and reviewed controls. It leaves populated fields, credentials, consent, and unsupported questions to the applicant. Some websites start uploading attachments as soon as the résumé field changes.

## Verify

- `npm run typecheck` and `npm run format:check`
- `go test ./...` and `go vet ./...`
- `npx playwright install chromium` once, then `npm test`
- The browser suite uses synthetic data for the extension and website. The extension's Go fixtures use port 3210 by default. To keep a development backend running on that port, set `$env:APPLYTALLY_API_BASE="http://127.0.0.1:13210"` before running `npm test`. If Windows Application Control blocks Go test binaries, set `$env:APPLYTALLY_FIXTURE_RUNNER="docker"` to use the Linux fixtures.
- `terraform -chdir=infra/terraform validate`, and `docker build .` for the Cloud Run image.
- Build the website with `npm run build:site`, then preview it with `npx http-server dist/site -p 4173`.
- `npm run package` builds the Chrome Web Store upload; see [docs/publishing.md](docs/publishing.md). Firefox and Safari targets live on the `firefox` branch.

Provider references are [OpenAI structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [OpenAI embeddings](https://platform.openai.com/docs/api-reference/embeddings), [TypeSafe's Jev API](https://api.typesafe.ai/redoc), and [GitHub public repositories](https://docs.github.com/en/rest/repos/repos#list-repositories-for-a-user).

To run ApplyTally on your own server with Docker Compose and Caddy, see [docs/self-hosting.md](docs/self-hosting.md) on the `deployment/server` branch.
