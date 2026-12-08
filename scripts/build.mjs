import { execFileSync } from "node:child_process";
import { build } from "esbuild";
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
// Targets: --browser=chrome (default) or firefox, or APPLYTALLY_BROWSER.
const browser =
  process.argv
    .find((arg) => arg.startsWith("--browser="))
    ?.slice("--browser=".length) ??
  process.env.APPLYTALLY_BROWSER ??
  "chrome";
if (!["chrome", "firefox"].includes(browser))
  throw new Error("APPLYTALLY_BROWSER must be chrome or firefox.");
const store = process.env.APPLYTALLY_STORE_BUILD === "1";
// Store builds go to dist/store (Chrome) or dist/store-firefox so they never
// replace the local build loaded unpacked from dist/extension or dist/firefox.
const output = resolve(
  root,
  "dist",
  browser === "chrome"
    ? store
      ? "store"
      : "extension"
    : store
      ? "store-firefox"
      : "firefox",
);
// Hosted builds: APPLYTALLY_API_BASE=https://api.example.com npm run build
const apiBase = (
  process.env.APPLYTALLY_API_BASE ?? "http://127.0.0.1:3210"
).replace(/\/+$/, "");
const api = new URL(apiBase);
const site = new URL(
  process.env.APPLYTALLY_SITE_URL ?? "https://applytally.app",
);
if (site.protocol !== "https:" || site.username || site.password) {
  throw new Error(
    "APPLYTALLY_SITE_URL must be an HTTPS website without credentials.",
  );
}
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
  ["node_modules/typescript/bin/tsc", "--noEmit"],
  {
    cwd: root,
    stdio: "inherit",
  },
);
cpSync(resolve(root, "extension", "static"), output, { recursive: true });
await build({
  entryPoints: {
    panel: resolve(root, "extension", "src", "panel.tsx"),
    background: resolve(root, "extension", "src", "background.ts"),
  },
  outdir: output,
  bundle: true,
  format: "esm",
  target: "es2023",
  minify: true,
  legalComments: "eof",
  define: {
    "process.env.NODE_ENV": '"production"',
    __API_ORIGIN__: JSON.stringify(api.origin),
    __BROWSER__: JSON.stringify(browser),
  },
});
// Firefox's website relay is a classic content script, not a module.
if (browser === "firefox")
  await build({
    entryPoints: [resolve(root, "extension", "src", "page-bridge.ts")],
    outfile: resolve(output, "page-bridge.js"),
    bundle: true,
    format: "iife",
    target: "es2023",
    minify: true,
  });
const manifestPath = resolve(output, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
// Local builds keep the original loopback permission; hosted builds may only
// reach their API origin.
if (api.hostname !== "127.0.0.1")
  manifest.host_permissions = [`${api.origin}/*`];
// Pages allowed to reach the extension: the website, plus loopback for local
// development builds.
const websitePages = [`https://${site.hostname}/*`];
if (api.hostname === "127.0.0.1" && !store)
  websitePages.push("http://127.0.0.1/*", "http://localhost/*");
manifest.externally_connectable.matches = websitePages;
// The key pins the extension ID for local Chrome builds; stores assign their own.
if (store || browser !== "chrome") delete manifest.key;
if (browser === "firefox") {
  delete manifest.minimum_chrome_version;
  // Firefox runs background scripts as an event page, has no
  // externally_connectable, and relays the website through a content script.
  manifest.background = { scripts: ["background.js"], type: "module" };
  delete manifest.externally_connectable;
  manifest.content_scripts = [
    {
      matches: websitePages,
      js: ["page-bridge.js"],
      run_at: "document_start",
      all_frames: false,
    },
  ];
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
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
