// Renders the toolbar PNGs from icons/applytally.svg. Run: node scripts/render-icons.mjs
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";

const root = resolve(import.meta.dirname, "..");
const svg = readFileSync(
  resolve(root, "extension/static/icons/applytally.svg"),
  "utf8",
);
const browser = await chromium.launch();
try {
  for (const size of [16, 32, 48, 128, 180]) {
    const page = await browser.newPage({
      viewport: { width: size, height: size },
    });
    await page.setContent(
      `<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg width="${size}" height="${size}" `)}</body></html>`,
    );
    const out =
      size === 180
        ? resolve(root, "site/apple-touch-icon.png")
        : resolve(root, `extension/static/icons/applytally-${size}.png`);
    await page.screenshot({ path: out, omitBackground: true });
    await page.close();
  }
} finally {
  await browser.close();
}
