import { execFileSync } from "node:child_process";
import { cpSync, existsSync, realpathSync, rmSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const output = resolve(root, "dist", "extension");
if (existsSync(output)) {
  if (realpathSync(output) !== output) {
    throw new Error(
      "Extension build output resolves outside its expected path.",
    );
  }
  rmSync(output, { recursive: true });
}
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc"], {
  cwd: root,
  stdio: "inherit",
});
cpSync(resolve(root, "extension", "static"), output, { recursive: true });
