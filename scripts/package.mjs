// Builds store uploads into dist/packages:
//   applytally-chrome-<version>.zip, applytally-firefox-<version>.zip and
//   applytally-source-<version>.tar.gz (the source Mozilla asks reviewers to build).
// Usage: APPLYTALLY_API_BASE=https://api.example.com APPLYTALLY_GECKO_ID=applytally@example.com npm run package
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const packages = resolve(root, "dist", "packages");
const apiBase = process.env.APPLYTALLY_API_BASE;
if (!apiBase?.startsWith("https://"))
  throw new Error("Set APPLYTALLY_API_BASE to the deployed HTTPS API.");
if (!process.env.APPLYTALLY_GECKO_ID)
  throw new Error("Set APPLYTALLY_GECKO_ID, e.g. applytally@your-domain.com.");
const { version } = JSON.parse(
  readFileSync(resolve(root, "extension", "static", "manifest.json"), "utf8"),
);
rmSync(packages, { recursive: true, force: true });
mkdirSync(packages, { recursive: true });
const run = (command, args, env = {}) =>
  execFileSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
const webExt = resolve(root, "node_modules", "web-ext", "bin", "web-ext.js");
for (const browser of ["chrome", "firefox"]) {
  run(process.execPath, ["scripts/build.mjs"], {
    APPLYTALLY_BROWSER: browser,
    APPLYTALLY_STORE_BUILD: "1",
  });
  const source = resolve(root, "dist", "store", browser);
  if (browser === "firefox")
    run(process.execPath, [webExt, "lint", "--source-dir", source]);
  const name = `applytally-${browser}-${version}.zip`;
  run(process.execPath, [
    webExt,
    "build",
    "--source-dir",
    source,
    "--artifacts-dir",
    packages,
    "--filename",
    name,
    "--overwrite-dest",
  ]);
}
run("tar", [
  "-czf",
  `dist/packages/applytally-source-${version}.tar.gz`,
  "extension",
  "scripts/build.mjs",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
  "README.md",
]);
console.log(`Store uploads are in ${packages}`);
