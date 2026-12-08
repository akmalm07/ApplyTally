// Builds the store upload: dist/packages/applytally-<browser>-<version>.zip.
// Usage: APPLYTALLY_API_BASE=https://api.example.com npm run package
//        APPLYTALLY_API_BASE=https://api.example.com npm run package:firefox
// The Firefox build also writes the source archive Mozilla asks for when an
// add-on is bundled or minified (applytally-firefox-<version>-source.zip).
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

const root = resolve(import.meta.dirname, "..");
const browser = process.argv.includes("--browser=firefox")
  ? "firefox"
  : "chrome";
const apiBase = process.env.APPLYTALLY_API_BASE;
if (!apiBase?.startsWith("https://"))
  throw new Error("Set APPLYTALLY_API_BASE to the deployed HTTPS API.");
execFileSync(process.execPath, ["scripts/build.mjs", `--browser=${browser}`], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, APPLYTALLY_STORE_BUILD: "1" },
});
const source = resolve(
  root,
  "dist",
  browser === "chrome" ? "store" : "store-firefox",
);
const { version } = JSON.parse(
  readFileSync(join(source, "manifest.json"), "utf8"),
);
const files = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path);
    else files.push(path);
  }
};
walk(source);
files.sort();

// A minimal ZIP writer (deflate, no extra fields) is all the store needs.
const locals = [];
const centrals = [];
let offset = 0;
for (const path of files) {
  const name = Buffer.from(relative(source, path).replaceAll("\\", "/"));
  const data = readFileSync(path);
  const packed = deflateRawSync(data, { level: 9 });
  const crc = crc32(data);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x0800, 6); // UTF-8 names
  header.writeUInt16LE(8, 8); // deflate
  header.writeUInt32LE(0x00210000, 10); // fixed 1980-01-01 timestamp
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(packed.length, 18);
  header.writeUInt32LE(data.length, 22);
  header.writeUInt16LE(name.length, 26);
  locals.push(header, name, packed);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(0x00210000, 12);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(offset, 42);
  centrals.push(central, name);
  offset += header.length + name.length + packed.length;
}
const directory = Buffer.concat(centrals);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(directory.length, 12);
end.writeUInt32LE(offset, 16);
const packages = resolve(root, "dist", "packages");
mkdirSync(packages, { recursive: true });
const target = join(packages, `applytally-${browser}-${version}.zip`);
writeFileSync(target, Buffer.concat([...locals, directory, end]));
if (browser === "chrome") {
  console.log(`Chrome Web Store upload: ${target}`);
} else {
  // Mozilla reviewers rebuild minified add-ons from source: the committed
  // tree, built with `npm ci` and the package:firefox command.
  const sourceZip = join(packages, `applytally-firefox-${version}-source.zip`);
  execFileSync("git", ["archive", "--format=zip", "-o", sourceZip, "HEAD"], {
    cwd: root,
  });
  const dirty = execFileSync("git", ["status", "--porcelain"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  console.log(`Firefox Add-ons upload: ${target}`);
  console.log(`Source code for review: ${sourceZip}`);
  if (dirty)
    console.warn(
      "Warning: uncommitted changes are in the add-on but not in the source archive. Commit, then package again.",
    );
}
