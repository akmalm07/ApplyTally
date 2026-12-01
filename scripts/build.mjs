import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";

const output = "dist/extension";
rmSync(output, { recursive: true, force: true });
execFileSync(process.execPath, ["node_modules/typescript/bin/tsc"], {
  stdio: "inherit",
});
cpSync("extension/static", output, { recursive: true });
