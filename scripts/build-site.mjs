import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const source = join(root, "site");
const dist = join(root, "dist");
const output = join(dist, "site");
const api = new URL(
  process.argv[2] ?? process.env.APPLYTALLY_API_BASE ?? "http://127.0.0.1:3210",
);
if (
  api.protocol !== "https:" &&
  !(api.protocol === "http:" && api.hostname === "127.0.0.1")
) {
  throw new Error("APPLYTALLY_API_BASE must be HTTPS or the local loopback.");
}

execFileSync(
  process.execPath,
  ["node_modules/typescript/bin/tsc", "--noEmit"],
  { cwd: root, stdio: "inherit" },
);
mkdirSync(dist, { recursive: true });
if (
  realpathSync(dist) !== dist ||
  (existsSync(output) && realpathSync(output) !== output)
) {
  throw new Error("Website build output resolves outside its expected path.");
}
rmSync(output, { recursive: true, force: true });
cpSync(source, output, {
  recursive: true,
  filter: (path) => path !== join(source, "src"),
});

const options = {
  bundle: true,
  format: "esm",
  legalComments: "eof",
  define: {
    "process.env.NODE_ENV": '"production"',
    __API_ORIGIN__: JSON.stringify(api.origin),
    __BROWSER__: JSON.stringify("chrome"),
  },
};
const client = await build({
  ...options,
  entryPoints: { site: join(source, "src", "client.tsx") },
  outdir: join(output, "assets"),
  entryNames: "[name]-[hash]",
  minify: true,
  target: "es2023",
  metafile: true,
});
const [bundle] = Object.keys(client.metafile.outputs);
const work = mkdtempSync(join(dist, "site-render-"));
try {
  const renderer = join(work, "render.mjs");
  await build({
    ...options,
    entryPoints: [join(source, "src", "render.tsx")],
    outfile: renderer,
    platform: "node",
    packages: "external",
  });
  const { renderPages } = await import(pathToFileURL(renderer).href);
  for (const { file, html } of renderPages(`/assets/${basename(bundle)}`)) {
    const target = join(output, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, html);
  }
} finally {
  rmSync(work, { recursive: true });
}
