import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
// Targets: --browser=chrome (default), firefox or safari, or APPLYTALLY_BROWSER.
const browser =
  process.argv
    .find((arg) => arg.startsWith("--browser="))
    ?.slice("--browser=".length) ??
  process.env.APPLYTALLY_BROWSER ??
  "chrome";
if (!["chrome", "firefox", "safari"].includes(browser))
  throw new Error("APPLYTALLY_BROWSER must be chrome, firefox or safari.");
// Store builds go to dist/store/<browser> so they never replace the local
// build a developer has loaded unpacked.
const output =
  process.env.APPLYTALLY_STORE_BUILD === "1"
    ? resolve(root, "dist", "store", browser)
    : resolve(root, "dist", browser === "chrome" ? "extension" : browser);
// Hosted builds: APPLYTALLY_API_BASE=https://api.example.com npm run build
const apiBase = (
  process.env.APPLYTALLY_API_BASE ?? "http://127.0.0.1:3210"
).replace(/\/+$/, "");
const api = new URL(apiBase);
if (
  api.protocol !== "https:" &&
  !(api.protocol === "http:" && api.hostname === "127.0.0.1")
) {
  throw new Error("APPLYTALLY_API_BASE must be HTTPS or the local loopback.");
}
if (existsSync(output)) {
  if (realpathSync(output) !== output) {
    throw new Error(
      "Extension build output resolves outside its expected path.",
    );
  }
  rmSync(output, { recursive: true });
}
execFileSync(
  process.execPath,
  ["node_modules/typescript/bin/tsc", "--outDir", output],
  {
    cwd: root,
    stdio: "inherit",
  },
);
cpSync(resolve(root, "extension", "static"), output, { recursive: true });
writeFileSync(
  resolve(output, "config.js"),
  `export const apiBase = ${JSON.stringify(api.origin)};\n` +
    `export const browser = ${JSON.stringify(browser)};\n`,
);
const manifestPath = resolve(output, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
// Local builds keep the original loopback permission; hosted builds may only
// reach their API origin.
if (api.hostname !== "127.0.0.1")
  manifest.host_permissions = [`${api.origin}/*`];
// The key pins the extension ID for local Chrome builds only.
if (process.env.APPLYTALLY_STORE_BUILD === "1" || browser !== "chrome")
  delete manifest.key;
if (browser !== "chrome") delete manifest.minimum_chrome_version;
if (browser === "firefox") {
  // Mozilla requires an add-on ID and a declaration of the data the add-on
  // sends: profile and résumé details, job page text, and sign-in tokens.
  manifest.browser_specific_settings = {
    gecko: {
      id: process.env.APPLYTALLY_GECKO_ID ?? "applytally@applytally.app",
      strict_min_version: "140.0",
      data_collection_permissions: {
        required: [
          "personallyIdentifyingInfo",
          "websiteContent",
          "authenticationInfo",
        ],
      },
    },
    // Firefox for Android reads the data declaration from version 142.
    gecko_android: { strict_min_version: "142.0" },
  };
}
// Safari has no identity API; it signs in with emailed codes only.
if (browser === "safari")
  manifest.permissions = manifest.permissions.filter(
    (permission) => permission !== "identity",
  );
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
