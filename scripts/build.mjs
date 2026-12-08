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
// Store builds go to dist/store so they never replace the local build a
// developer has loaded unpacked from dist/extension.
const output =
  process.env.APPLYTALLY_STORE_BUILD === "1"
    ? resolve(root, "dist", "store")
    : resolve(root, "dist", "extension");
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
    // main builds Chrome only; the firefox branch adds a Firefox target.
    __BROWSER__: JSON.stringify("chrome"),
  },
});
const manifestPath = resolve(output, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
// Local builds keep the original loopback permission; hosted builds may only
// reach their API origin.
if (api.hostname !== "127.0.0.1")
  manifest.host_permissions = [`${api.origin}/*`];
manifest.externally_connectable.matches = [`https://${site.hostname}/*`];
if (api.hostname === "127.0.0.1" && process.env.APPLYTALLY_STORE_BUILD !== "1")
  manifest.externally_connectable.matches.push(
    "http://127.0.0.1/*",
    "http://localhost/*",
  );
// The key pins the extension ID for local builds; the store assigns its own.
if (process.env.APPLYTALLY_STORE_BUILD === "1") delete manifest.key;
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
