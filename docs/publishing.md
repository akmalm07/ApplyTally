# Publishing the extension

ApplyTally ships to the Chrome Web Store. Firefox and Safari targets live on the `firefox` branch and are not maintained on `main`. Deploy the API first ([deploy.md](deploy.md)): the store build can reach only its HTTPS origin.

## Builds

| Command | Output | Use |
|---|---|---|
| `npm run build` | `dist/extension` | Load unpacked in Chrome for development |
| `npm run package` | `dist/packages/applytally-chrome-<version>.zip` | Chrome Web Store upload |

```powershell
$env:APPLYTALLY_API_BASE = "<api_url from terraform output>"; npm run package
```

`api_url` is the Cloud Run URL unless you map a custom domain such as `api.applytally.app` and set the `api_url` Terraform variable. Choose it before the first upload, because the store build may reach only that origin. The store build goes to `dist/store`, drops the development `key` (the store assigns the ID) and never replaces your unpacked build. Raise `version` in `extension/static/manifest.json` for every upload.

## Chrome Web Store

1. Register a developer account ($5, two-step verification required).
2. Upload the zip as a draft to get the extension ID. Add `https://<id>.chromiumapp.org/` to the Google OAuth web client's redirect URIs, and `chrome-extension://<id>` to the `extension_origins` Terraform variable (or `APPLYTALLY_ALLOWED_ORIGINS` when self-hosting). The same Web client serves the website and the extension; set `GOOGLE_EXTENSION_CLIENT_ID` only to give the extension a client of its own. The allowed extension ID also lets the website's Profile page find the extension.
3. Listing: description, 128 px icon, screenshots at 1280×800, 440×280 promo tile, category and support email.
4. Privacy: state the single purpose, justify `activeTab`, `scripting`, `storage`, `identity` and the API host permission, answer no remote code, declare personally identifiable information, website content and authentication information, certify Limited Use, and link the privacy policy.

## Not yet verified

- Google sign-in has not been tried with the store-assigned ID.
