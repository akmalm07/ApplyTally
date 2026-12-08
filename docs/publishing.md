# Publishing the extension

ApplyTally ships to the Chrome Web Store, and from the `firefox` branch to Firefox Add-ons (AMO). Deploy the API first ([deploy.md](deploy.md)): a store build can reach only its HTTPS origin.

## Builds

| Command | Output | Use |
|---|---|---|
| `npm run build` | `dist/extension` | Load unpacked in Chrome for development |
| `npm run package` | `dist/packages/applytally-chrome-<version>.zip` | Chrome Web Store upload |
| `npm run build:firefox` | `dist/firefox` | Load in Firefox from `about:debugging` → This Firefox → Load Temporary Add-on (pick `manifest.json`) |
| `npm run package:firefox` | `dist/packages/applytally-firefox-<version>.zip` and `…-source.zip` | Firefox Add-ons upload, plus the source archive Mozilla asks for |
| `npm run lint:firefox` | — | Mozilla's `web-ext lint` on the Firefox build |
| `npm run test:firefox` | — | Firefox suite in a real Firefox 140+ (`FIREFOX_BIN`), see below |

```powershell
$env:APPLYTALLY_API_BASE = "<api_url from terraform output>"; npm run package
```

`api_url` is the Cloud Run URL unless you map a custom domain such as `api.applytally.app` and set the `api_url` Terraform variable. Choose it before the first upload, because the store build may reach only that origin. The store build goes to `dist/store`, drops the development `key` (the store assigns the ID) and never replaces your unpacked build. Raise `version` in `extension/static/manifest.json` for every upload.

## Chrome Web Store

1. Register a developer account ($5, two-step verification required).
2. Upload the zip as a draft to get the extension ID. Add `https://<id>.chromiumapp.org/` to the Google OAuth web client's redirect URIs, and `chrome-extension://<id>` to the `extension_origins` Terraform variable (or `APPLYTALLY_ALLOWED_ORIGINS` when self-hosting). The same Web client serves the website and the extension; set `GOOGLE_EXTENSION_CLIENT_ID` only to give the extension a client of its own. The allowed extension ID also lets the website's Profile page find the extension.
3. Listing: description, 128 px icon, screenshots at 1280×800, 440×280 promo tile, category and support email.
4. Privacy: state the single purpose, justify `activeTab`, `scripting`, `storage`, `identity` and the API host permission, answer no remote code, declare personally identifiable information, website content and authentication information, certify Limited Use, and link the privacy policy.

## Firefox Add-ons

The Firefox build is the same extension with four differences, all made by `scripts/build.mjs --browser=firefox`:

- **Background**: an event page (`background.scripts`) instead of a service worker.
- **Website link**: Firefox has no `externally_connectable`, so a content script (`page-bridge.js`) on the website relays the website's messages for the payment tab sign-in and the Profile page. The background checks the tab, frame, origin and path exactly as it does for Chrome.
- **Add-on ID**: `applytally@applytally.app` (override with `APPLYTALLY_GECKO_ID` before the first upload; it cannot change afterwards), Firefox 140+ on desktop and 142+ on Android, with Mozilla's data collection declaration (personally identifying information, website content, authentication information).
- **File pickers**: Firefox closes the toolbar popup when a file picker opens, so choosing a file continues in a tab on the same view.

Steps:

1. Commit, then run `npm run package:firefox` with `APPLYTALLY_API_BASE` set. The source archive is the committed tree; the script warns when the working tree has changes the archive would miss.
2. Create a developer account at addons.mozilla.org and submit the add-on zip as a listed add-on. Because the build is bundled and minified, upload the source archive when asked, with these build steps: Node 22.2+, `npm ci`, then `APPLYTALLY_API_BASE=<api> npm run package:firefox`; the add-on is in `dist/store-firefox`.
3. Allow Firefox on the server: add `moz-extension://*` to `APPLYTALLY_ALLOWED_ORIGINS` (or the `extension_origins` Terraform variable). Firefox gives each installation its own random `moz-extension://` origin, so this entry accepts any one of them; web pages cannot send that scheme, and every account route still needs a signed-in token.
4. Google sign-in: add `https://fe8157183c4e81d768ccfa5482182760399d2e09.extensions.allizom.org/` to the Google OAuth web client's redirect URIs. That is Firefox's `identity.getRedirectURL()` for `applytally@applytally.app` (the Firefox suite checks it); it changes with the add-on ID. Email-code sign-in needs no setup.
5. Listing: summary, description, icon, screenshots, categories, support email and the privacy policy URL. `web-ext lint` reports two warnings, both inside React DOM's `dangerouslySetInnerHTML` support, which ApplyTally does not use.

### Testing in Firefox

`npm run test:firefox` installs `dist/firefox` into a real Firefox through WebDriver BiDi (Puppeteer) and runs the hosted and local Go fixtures. It covers profile building, the fit check, approved autofill and its refusal on a new document, email sign-in, the payment tab signing in through the relay, the website Profile page saving into the add-on, and refusal of other pages, forged sessions and replayed handoffs. Build first: `npm run build:firefox` and `npm run build:site`. Playwright's Firefox cannot open extension pages, so this suite needs an installed Firefox; it is skipped when none is found. It sets `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1` for that test browser only, so BiDi may script the add-on's pages.

## Not yet verified

- Google sign-in has not been tried with the store-assigned Chrome ID, or in Firefox.
- The Firefox add-on has not been submitted to AMO or run on Firefox for Android.
