# Publishing the extension

ApplyTally ships one codebase to three stores. Deploy the API first ([deploy.md](deploy.md)); every store build talks only to its HTTPS origin.

## Builds

| Command | Output | Use |
|---|---|---|
| `npm run build` | `dist/extension` | Chrome, loaded unpacked for development |
| `npm run build:firefox` | `dist/firefox` | Firefox, `about:debugging` › Load Temporary Add-on |
| `npm run build:safari` | `dist/safari` | Input to Apple's converter on a Mac |
| `npm run lint:firefox` | — | Mozilla's add-on checker on the Firefox build |
| `npm run package` | `dist/packages` | Store uploads (needs the variables below) |

```powershell
$env:APPLYTALLY_API_BASE = "<api_url from terraform output>"; $env:APPLYTALLY_GECKO_ID = "applytally@applytally.app"; npm run package
```

`api_url` is the Cloud Run URL unless you map a custom domain such as `api.applytally.app` and set the `api_url` Terraform variable. Choose this before the first store upload, because store builds may reach only that origin.

`npm run package` writes `applytally-chrome-<version>.zip`, `applytally-firefox-<version>.zip` (after a clean `web-ext lint`) and `applytally-source-<version>.tar.gz`. Store builds go to `dist/store/<browser>` and never replace your unpacked development build. Raise `version` in `extension/static/manifest.json` for every upload.

What differs per browser:

- **Chrome** keeps `minimum_chrome_version`. Store builds drop the development `key`, so the store assigns the extension ID.
- **Firefox** gets `browser_specific_settings.gecko`: the add-on ID (`APPLYTALLY_GECKO_ID`, permanent once listed), Firefox 140 or later (Android 142), and `data_collection_permissions` declaring personal details, website content and sign-in data. In the toolbar popup, choosing a file continues in a tab, because Firefox can close the popup when a file picker opens.
- **Safari** drops the `identity` permission. Safari has no `identity.launchWebAuthFlow`, so it offers emailed sign-in codes only.
- **All three** bind each autofill review to its page with a random mark kept in the extension's isolated world. Chrome also checks its document ID.

## Google sign-in redirects

Add each browser's redirect URI to the Google OAuth web client (`identity.getRedirectURL()` in that browser):

- Chrome: `https://<chrome-web-store-id>.chromiumapp.org/`
- Firefox: `https://<hash>.extensions.allizom.org/`, derived from the add-on ID

## Chrome Web Store

1. Register a developer account ($5, two-step verification required).
2. Upload `applytally-chrome-<version>.zip` as a draft to get the extension ID, then add its redirect URI above.
3. Listing: description, 128 px icon, screenshots at 1280×800, 440×280 promo tile, category and support email.
4. Privacy: state the single purpose, justify `activeTab`, `scripting`, `storage`, `identity` and the API host permission, answer no remote code, declare personally identifiable information, website content and authentication information, certify Limited Use, and link the privacy policy.

## Firefox Add-ons (AMO)

1. Upload `applytally-firefox-<version>.zip`.
2. Upload `applytally-source-<version>.tar.gz` as source. In the reviewer notes, give the rebuild steps with Node 20.11 or later: `npm ci`, then `npm run build:firefox` with the same `APPLYTALLY_API_BASE` and `APPLYTALLY_GECKO_ID` and `APPLYTALLY_STORE_BUILD=1`. The output in `dist/store/firefox` matches the upload file for file. This was checked against a clean extract of the source archive.
3. Add the Firefox redirect URI above, then sign in with Google in the signed build to confirm it.

## Safari (Mac required)

1. Join the Apple Developer Program ($99 a year).
2. Build a store copy with `APPLYTALLY_STORE_BUILD=1 npm run build:safari`, then run `xcrun safari-web-extension-converter dist/store/safari --app-name ApplyTally`.
3. In Xcode, set the bundle ID and team, then archive and submit through App Store Connect with privacy labels and the privacy policy URL.
4. Before submitting, decide how card setup appears in the Safari build. App Store rules on in-app payment may apply.

## Not yet verified

- Firefox 160 was run end to end on 2026-12-02 against the hosted development server: email sign-in, résumé file import, fit checks, approved autofill, DOCX download, refusal after a page reload (not billed), review restore, and the account view. The run was scripted with WebDriver BiDi and is not yet part of `npm test`. The toolbar popup's file-picker handoff could not be automated and still needs a manual check.
- The Safari build has not been run (it needs a Mac).
- Google sign-in has not been tried with a store-assigned ID in any browser.
