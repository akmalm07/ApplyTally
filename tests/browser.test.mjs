import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

const bundle = resolve("dist/extension");
const manifest = JSON.parse(
  readFileSync(join(bundle, "manifest.json"), "utf8"),
);
const extensionId = createHash("sha256")
  .update(Buffer.from(manifest.key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (value) => "abcdefghijklmnop"[parseInt(value, 16)]);

const csv = Buffer.from(
  "School Name,Degree Name,Start Date,End Date,Notes\nExample Conservatory,Bachelor of Music,2018,2022,Classical piano performance\n",
);

const listing = readFileSync(
  new URL("./fixtures/job.html", import.meta.url),
  "utf8",
);

const structured = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Open roles</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Northstar"},{"@type":"JobPosting","title":"Backend Engineer","hiringOrganization":{"name":"Northstar"},"jobLocation":{"address":{"addressLocality":"Boston"}},"description":"<p>We are hiring for our platform team. This is a full-time opening for a backend engineer.</p><p>Go and PostgreSQL</p><p>Event-driven architecture</p><p>Kubernetes certification</p>"}]}</script>
<main><h1>Open roles</h1><p>View posting details.</p></main></html>`;

async function visible(locator) {
  await locator.waitFor({ state: "visible", timeout: 6500 });
}

async function eventually(callback, description) {
  let last;
  for (let i = 0; i < 100; i++) {
    try {
      return await callback();
    } catch (error) {
      last = error;
      await wait(75);
    }
  }
  throw new Error(description, { cause: last });
}

test(
  "shipped Chromium extension with Go and fixture upstreams",
  { timeout: 120000 },
  async (t) => {
    const fixtureDir = mkdtempSync(join(tmpdir(), "alorun-fixture-"));
    const executable = join(
      fixtureDir,
      process.platform === "win32" ? "backend.exe" : "backend",
    );
    execFileSync("go", ["test", "-c", "-o", executable, "./backend"], {
      stdio: "inherit",
    });
    const backend = spawn(executable, ["-test.run=^TestBrowserFixture$"], {
      env: { ...process.env, ALORUN_BROWSER_TEST_SERVER: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let backendOutput = "";
    for (const stream of [backend.stdout, backend.stderr]) {
      stream.on("data", (chunk) => {
        backendOutput += chunk;
      });
    }
    t.after(() => {
      if (backend.exitCode === null) backend.kill();
    });
    await eventually(async () => {
      assert.equal(backend.exitCode, null, backendOutput);
      const health = await fetch("http://127.0.0.1:3210/healthz");
      assert.equal(health.status, 200);
      assert.equal(health.headers.get("x-alorun-fixture"), "ready");
    }, "Go fixture did not start. Stop any backend already on port 3210 before this test.");

    const server = createServer((req, res) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (req.url === "/structured") res.end(structured);
      else if (req.url === "/blank")
        res.end("<main><h1>No description</h1></main>");
      else res.end(listing);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const context = await chromium.launchPersistentContext(
      join(fixtureDir, "chromium"),
      {
        channel: "chromium",
        headless: true,
        args: [
          `--disable-extensions-except=${bundle}`,
          `--load-extension=${bundle}`,
        ],
        viewport: { width: 452, height: 600 },
        acceptDownloads: true,
      },
    );
    t.after(() => context.close());
    const page = context.pages()[0];
    await page.goto(`${base}/job`);
    const popupURL = `chrome-extension://${extensionId}/panel.html`;
    const panel = await context.newPage();
    const errors = [];
    panel.on("pageerror", (error) => errors.push(error.message));
    await panel.goto(popupURL);
    const status = (message) => panel.locator("#status").getByText(message);
    const setActive = async (expected) => {
      await page.bringToFront();
      await eventually(async () => {
        const activeURL = await panel.evaluate(
          async () =>
            (
              await chrome.tabs.query({ active: true, lastFocusedWindow: true })
            )[0]?.url,
        );
        assert.equal(activeURL, `${base}/${expected}`);
      }, "Chromium did not select the fixture job tab.");
    };

    await t.test(
      "manual onboarding, public GitHub, LinkedIn, and profile persistence",
      async () => {
        await visible(
          panel.getByRole("heading", { name: "Build your profile" }),
        );
        await panel.getByLabel("Full name").fill("Zoë Example");
        await panel
          .getByLabel("Email", { exact: true })
          .fill("applicant@example.test");
        await panel
          .getByLabel("Phone", { exact: true })
          .fill("+1 555 123 4567");
        await panel.getByLabel("City", { exact: true }).fill("Boston");
        await panel
          .getByLabel("LinkedIn profile URL")
          .fill("https://www.linkedin.com/in/example");
        await panel
          .getByRole("button", { name: "Save profile", exact: true })
          .click();
        await visible(status(/Add at least one/));
        await panel.getByRole("button", { name: "Add experience" }).click();
        await panel
          .getByLabel("Title", { exact: true })
          .fill("Platform Engineer");
        await panel
          .getByLabel("Organization", { exact: true })
          .fill("North & Oak");
        await panel
          .getByLabel("Details", { exact: true })
          .fill("Built Go systems with PostgreSQL.");
        await panel.getByRole("button", { name: "Add to profile" }).click();
        await panel.locator('[name="github"]').fill("example");
        await panel
          .getByRole("button", { name: "Import", exact: true })
          .click();
        await visible(panel.getByText("queue-worker", { exact: true }));
        await panel.locator("#linkedin-files").setInputFiles({
          name: "Education.csv",
          mimeType: "text/csv",
          buffer: csv,
        });
        await visible(panel.getByText("Bachelor of Music", { exact: true }));
        await panel.reload();
        await visible(
          panel.getByRole("heading", { name: "Build your profile" }),
        );
        assert.equal(
          await panel.getByLabel("Full name").inputValue(),
          "Zoë Example",
        );
        assert.equal(await panel.locator("#evidence-list > li").count(), 3);
        await panel
          .getByRole("button", { name: "Save profile", exact: true })
          .click();
        await visible(panel.getByRole("heading", { name: "Check this job" }));
        await panel.reload();
        await visible(panel.getByRole("heading", { name: "Check this job" }));
        await panel
          .getByRole("button", { name: "Edit profile", exact: true })
          .click();
        await visible(
          panel.getByRole("heading", { name: "Edit your profile" }),
        );
        assert.equal(
          await panel.getByLabel("Full name").inputValue(),
          "Zoë Example",
        );
        assert.equal(await panel.locator("#evidence-list > li").count(), 3);
        await panel.getByRole("button", { name: "Job", exact: true }).click();
      },
    );

    await t.test(
      "job JSON, hybrid fit, score, filters, preview and DOCX download",
      async () => {
        await setActive("job");
        await panel
          .getByRole("button", { name: "Check fit", exact: true })
          .click();
        await visible(panel.getByText("80/100", { exact: true }));
        await visible(panel.getByText("No related evidence in your profile."));
        assert.equal(
          await panel
            .getByText("Control the browser and submit the form")
            .count(),
          0,
        );
        await panel.getByRole("button", { name: "Continue to résumé" }).click();
        await panel
          .getByRole("combobox", { name: "Filter evidence" })
          .selectOption("education");
        assert.equal(
          await panel
            .getByRole("checkbox", { name: /Bachelor of Music/ })
            .isChecked(),
          false,
        );
        await panel
          .getByRole("combobox", { name: "Filter evidence" })
          .selectOption("matched");
        await panel.getByRole("checkbox", { name: /queue-worker/ }).uncheck();
        await panel.getByText("Preview résumé", { exact: true }).click();
        assert.equal(
          await panel
            .locator(".document")
            .getByText("queue-worker", { exact: true })
            .count(),
          0,
        );
        await visible(
          panel
            .locator(".document")
            .getByText("Platform Engineer · North & Oak"),
        );
        const [download] = await Promise.all([
          panel.waitForEvent("download"),
          panel.getByRole("button", { name: "Download DOCX" }).click(),
        ]);
        assert.equal(
          download.suggestedFilename(),
          "Alorun-Backend-Engineer-Resume.docx",
        );
        const downloaded = await readFile(await download.path());
        assert.equal(downloaded.subarray(0, 4).toString("hex"), "504b0304");
        const screenshots = resolve("test-results");
        mkdirSync(screenshots, { recursive: true });
        await panel.evaluate(() => window.scrollTo(0, 0));
        await panel.screenshot({ path: join(screenshots, "job-review.png") });
      },
    );

    await t.test(
      "approval protects existing, sensitive and cross-form controls",
      async () => {
        await setActive("job");
        await panel.getByRole("button", { name: "Review autofill" }).click();
        await visible(
          panel.getByRole("heading", { name: "Approve application autofill" }),
        );
        assert.equal(await page.locator("#given").inputValue(), "");
        assert.equal(
          await page
            .locator("#resume")
            .evaluate((element) => element.files.length),
          0,
        );
        await panel
          .getByRole("button", { name: "Cancel", exact: true })
          .click();
        assert.equal(await page.locator("#email").inputValue(), "");
        await setActive("job");
        await panel.getByRole("button", { name: "Review autofill" }).click();
        await visible(panel.getByRole("button", { name: "Approve & fill" }));
        const plan = panel.locator(".fill-review");
        assert.equal(
          await plan.getByText("Gender", { exact: true }).count(),
          0,
        );
        assert.equal(
          await plan.getByText("Phone number", { exact: true }).count(),
          0,
        );
        await panel.getByRole("button", { name: "Approve & fill" }).click();
        await visible(status(/Filled First name/));
        assert.equal(await page.locator("#given").inputValue(), "Zoë");
        assert.equal(await page.locator("#family").inputValue(), "Example");
        assert.equal(
          await page.locator("#email").inputValue(),
          "applicant@example.test",
        );
        assert.equal(
          await page.locator("#linkedin").inputValue(),
          "https://www.linkedin.com/in/example",
        );
        assert.equal(await page.locator("#phone").inputValue(), "Existing");
        assert.equal(
          await page.locator("#password").inputValue(),
          "Private form contents",
        );
        assert.equal(await page.locator("#gender").inputValue(), "");
        assert.equal(await page.locator("#newsletter").inputValue(), "");
        assert.equal(
          await page
            .locator("#cover")
            .evaluate((element) => element.files.length),
          0,
        );
        assert.equal(await page.locator("#agree").isChecked(), false);
        assert.equal(
          await page
            .locator("#resume")
            .evaluate((element) => element.files[0].name),
          "Alorun-Backend-Engineer-Resume.docx",
        );
        assert.equal(
          await page.locator("body").getAttribute("data-submitted"),
          null,
        );
        assert.equal(
          await page.locator("body").getAttribute("data-input-observed"),
          "yes",
        );
      },
    );

    await t.test(
      "late field replacement and changed tab invalidate approval",
      async () => {
        await page.reload();
        await setActive("job");
        await panel
          .getByRole("button", { name: "Check this tab again" })
          .click();
        await visible(
          panel.getByRole("button", { name: "Continue to résumé" }),
        );
        await panel.getByRole("button", { name: "Continue to résumé" }).click();
        await panel.getByRole("button", { name: "Review autofill" }).click();
        await visible(panel.getByRole("button", { name: "Approve & fill" }));
        await page
          .locator("#email")
          .evaluate((element) => element.replaceWith(element.cloneNode()));
        await panel.getByRole("button", { name: "Approve & fill" }).click();
        await visible(status(/form changed or approval expired/i));
        assert.equal(await page.locator("#given").inputValue(), "");
        for (const [selector, attribute, value] of [
          ["#email", "form", "mailing-list"],
          ["#job-application", "action", "/different-destination"],
        ]) {
          await panel.getByRole("button", { name: "Review autofill" }).click();
          await visible(panel.getByRole("button", { name: "Approve & fill" }));
          await page
            .locator(selector)
            .evaluate(
              (element, [name, next]) => element.setAttribute(name, next),
              [attribute, value],
            );
          await panel.getByRole("button", { name: "Approve & fill" }).click();
          await visible(status(/form changed or approval expired/i));
          assert.equal(await page.locator("#given").inputValue(), "");
          assert.equal(await page.locator("#email").inputValue(), "");
          assert.equal(
            await page
              .locator("#resume")
              .evaluate((element) => element.files.length),
            0,
          );
          await page
            .locator(selector)
            .evaluate(
              (element, name) => element.removeAttribute(name),
              attribute,
            );
        }
        await panel.getByRole("button", { name: "Review autofill" }).click();
        await visible(panel.getByRole("button", { name: "Approve & fill" }));
        await page.goto(`${base}/other`);
        await setActive("other");
        await panel.getByRole("button", { name: "Approve & fill" }).click();
        await visible(status(/job page changed/i));
        assert.equal(await page.locator("#given").inputValue(), "");
      },
    );

    await t.test(
      "reopened reviews require the same document even at the same URL",
      async () => {
        await page.goto(`${base}/job`);
        await setActive("job");
        await panel
          .getByRole("button", { name: "Check this tab again" })
          .click();
        await visible(
          panel.getByRole("button", { name: "Continue to résumé" }),
        );
        await panel.reload();
        await visible(
          panel.getByRole("button", { name: "Continue to résumé" }),
        );
        await page.reload();
        await setActive("job");
        await panel.reload();
        await visible(
          panel.getByRole("button", { name: "Check fit", exact: true }),
        );
      },
    );

    await t.test(
      "structured JobPosting, missing form and no-description error",
      async () => {
        await page.goto(`${base}/structured`);
        await setActive("structured");
        await panel
          .getByRole("button", { name: "Check fit", exact: true })
          .click();
        await visible(panel.getByRole("heading", { name: "Backend Engineer" }));
        await visible(panel.getByText("Northstar · Boston"));
        await panel.getByRole("button", { name: "Continue to résumé" }).click();
        await page.evaluate(() => {
          const unrelated = document.createElement("form");
          unrelated.id = "contact";
          unrelated.innerHTML =
            '<label>Full name <input autocomplete="name"></label><label>Email <input type="email" name="email"></label>';
          document.body.append(unrelated);
        });
        await panel.getByRole("button", { name: "Review autofill" }).click();
        await visible(status(/could not identify one application form/i));
        await page.goto(`${base}/blank`);
        await setActive("blank");
        await panel
          .getByRole("button", { name: "Check this tab again" })
          .click();
        await visible(status(/no readable job description/i));
      },
    );

    await t.test("manual skills and selective AI résumé autofill", async () => {
      await panel.getByRole("button", { name: "Profile", exact: true }).click();
      await panel.getByRole("button", { name: "Add skill" }).click();
      assert.equal(await panel.getByLabel("Entry type").inputValue(), "skill");
      await panel.getByLabel("Title", { exact: true }).fill("Rust");
      await panel.getByRole("button", { name: "Add to profile" }).click();
      const entries = panel.locator("#evidence-list");
      await visible(entries.getByText("Rust", { exact: true }));
      await panel.getByText("AI résumé autofill", { exact: true }).click();
      const resumeText =
        "Avery Example\nresume@fixture.test\nData Analyst at River Works\n2023–2025\nSkills: SQL, Google Sheets.";
      await panel.locator("#resume-file").setInputFiles({
        name: "resume.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(resumeText),
      });
      await panel.getByRole("button", { name: "Find profile details" }).click();
      const suggestions = panel.locator("#resume-suggestions");
      await visible(
        suggestions.getByRole("checkbox", { name: /Data Analyst/ }),
      );
      assert.equal(await suggestions.getByText("Invented a cure").count(), 0);
      assert.equal(
        await suggestions.getByText("resume@fixture.test").count(),
        0,
      );
      assert.equal(await entries.getByText("Data Analyst").count(), 0);
      await suggestions
        .getByRole("checkbox", { name: /Data Analyst/ })
        .uncheck();
      const screenshots = resolve("test-results");
      mkdirSync(screenshots, { recursive: true });
      await panel.screenshot({ path: join(screenshots, "resume-import.png") });
      await panel
        .getByRole("button", { name: "Add selected to draft" })
        .click();
      await visible(entries.getByText("SQL", { exact: true }));
      assert.equal(await entries.getByText("Data Analyst").count(), 0);
      assert.equal(
        await panel.getByLabel("Full name").inputValue(),
        "Zoë Example",
      );
      await panel.getByRole("button", { name: "Edit SQL" }).click();
      await panel.getByLabel("Title", { exact: true }).fill("SQL reporting");
      await panel.getByRole("button", { name: "Update entry" }).click();
      await panel
        .getByRole("button", { name: "Save profile", exact: true })
        .click();
      await visible(panel.getByRole("heading", { name: "Check this job" }));
      await panel
        .getByRole("button", { name: "Edit profile", exact: true })
        .click();
      await visible(entries.getByText("SQL reporting", { exact: true }));
    });

    await t.test(
      "version library ranks originals and saves a tailored copy once",
      async () => {
        await panel
          .getByRole("button", { name: "Résumés", exact: true })
          .click();
        await visible(panel.getByRole("heading", { name: "Résumé library" }));
        const addVersion = async (name, text) => {
          await panel
            .getByRole("button", { name: "Add résumé version" })
            .click();
          await panel.getByLabel("Résumé text", { exact: true }).fill(text);
          await panel
            .getByRole("button", { name: "Find profile details" })
            .click();
          const versionName = panel.getByLabel("Résumé version name");
          await versionName.fill(name);
          await versionName.press("Enter");
          await visible(panel.getByRole("heading", { name, exact: true }));
        };
        const analytics =
          "Avery Example\nData Analyst at River Works\n2023–2025\nSkills: SQL.";
        await addVersion("Analytics résumé", analytics);
        await addVersion(
          "Systems résumé",
          "Systems projects\nEvent-driven architecture\nImplemented asynchronous message processing.",
        );
        const [original] = await Promise.all([
          panel.waitForEvent("download"),
          panel
            .locator("#resume-library article")
            .filter({ hasText: "Analytics résumé" })
            .getByRole("button", { name: "Download original" })
            .click(),
        ]);
        assert.equal(await readFile(await original.path(), "utf8"), analytics);
        await panel.getByRole("button", { name: "Job", exact: true }).click();
        await page.goto(`${base}/job`);
        await setActive("job");
        await panel
          .getByRole("button", { name: "Check fit", exact: true })
          .click();
        await visible(
          panel.getByRole("heading", { name: "Tailored résumé", exact: true }),
        );
        await visible(panel.getByText("Based on Systems résumé"));
        await panel.getByRole("button", { name: "Continue to résumé" }).click();
        assert.equal(
          await panel
            .getByRole("checkbox", { name: /Platform Engineer/ })
            .isChecked(),
          true,
        );
        assert.equal(
          await panel
            .getByRole("checkbox", { name: /Event-driven architecture/ })
            .isChecked(),
          true,
        );
        await panel
          .getByRole("button", { name: "Check this tab again" })
          .click();
        await visible(
          panel.getByRole("button", { name: "Continue to résumé" }),
        );
        await panel
          .getByRole("button", { name: "Open résumé library" })
          .click();
        assert.equal(await panel.locator("#resume-library article").count(), 3);
        const screenshots = resolve("test-results");
        mkdirSync(screenshots, { recursive: true });
        await panel.evaluate(() => window.scrollTo(0, 0));
        await panel.screenshot({
          path: join(screenshots, "resume-library.png"),
        });
      },
    );

    await t.test("clear profile and narrow layout", async () => {
      await panel.getByRole("button", { name: "Profile", exact: true }).click();
      await panel.setViewportSize({ width: 320, height: 560 });
      assert.equal(
        await panel.evaluate(() => document.documentElement.scrollWidth <= 320),
        true,
      );
      panel.once("dialog", (dialog) => dialog.accept());
      await panel.getByRole("button", { name: "Clear profile" }).click();
      await visible(status("Profile cleared."));
      await panel.reload();
      await visible(panel.getByRole("heading", { name: "Build your profile" }));
      assert.equal(await panel.getByLabel("Full name").inputValue(), "");
      const screenshots = resolve("test-results");
      mkdirSync(screenshots, { recursive: true });
      await panel.evaluate(() => window.scrollTo(0, 0));
      await panel.screenshot({ path: join(screenshots, "profile-narrow.png") });
    });
    assert.deepEqual(errors, []);
  },
);
