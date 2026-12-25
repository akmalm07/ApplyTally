import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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

const fixtureURL = new URL(
  process.env.APPLYTALLY_API_BASE ?? "http://127.0.0.1:3210",
);
assert.equal(fixtureURL.protocol, "http:");
assert.equal(fixtureURL.hostname, "127.0.0.1");
assert.ok(fixtureURL.port, "Set a loopback port for the Go fixtures.");
const fixtureApi = fixtureURL.origin;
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
// Laid out like LinkedIn's Positions.csv, saved by the browser as a second
// download, with Windows line endings and a current role.
const positionsCsv = Buffer.from(
  "\ufeffCompany Name,Title,Description,Location,Started On,Finished On\r\n" +
    'Example Studio,Accompanist,"Rehearsal pianist for the spring season.\r\n- Played 40 performances",Remote,Mar 2022,\r\n',
);

const listing = readFileSync(
  new URL("./fixtures/job.html", import.meta.url),
  "utf8",
);

const structured = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Open roles</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Northstar"},{"@type":"JobPosting","title":"Backend Engineer","hiringOrganization":{"name":"Northstar"},"jobLocation":{"address":{"addressLocality":"Boston"}},"description":"<p>We are hiring for our platform team. This is a full-time opening for a backend engineer.</p><p>Go and PostgreSQL</p><p>Event-driven architecture</p><p>Kubernetes certification</p>"}]}</script>
<main><h1>Open roles</h1><p>View posting details.</p></main></html>`;

const postingSection = `<section id="job-description"><h2>Qualifications</h2><p>Go and PostgreSQL</p><p>Event-driven architecture</p><p>Kubernetes certification</p></section>`;

// A later application step: its form has no résumé upload or application hint.
const secondStep = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Step 2</title>
<main><h1>Tell us more</h1><form><label>GitHub profile <input id="github"></label><label>City <input id="city"></label><button>Next</button></form></main>
<script>document.addEventListener("submit", (event) => event.preventDefault());</script></html>`;

// The application form sits in a same-site frame, inside a closed shadow root.
const embedded = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Backend Engineer</title>
<main><h1>Backend Engineer</h1><p>Northstar in Boston</p>${postingSection}
<iframe src="/frame" title="Application" style="width:420px;height:320px;border:0"></iframe></main></html>`;
const framed = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Apply</title>
<application-form></application-form>
<script>
customElements.define("application-form", class extends HTMLElement {
  connectedCallback() {
    const root = this.attachShadow({ mode: "closed" });
    root.innerHTML = '<form id="candidate-application"><label>First name <input id="given"></label><label>Email <input id="email" type="email"></label><label>Resume/CV <input id="resume" type="file" accept=".pdf,.docx"></label></form>';
    window.applicationRoot = root;
  }
});
</script></html>`;

// Fixtures run through `go test` because Windows Application Control blocks
// freshly compiled test binaries started directly. They stop through a
// test-only route because killing `go` does not stop its child on Windows.
function startFixture(name, flag) {
  const args = ["test", "-count=1", `-run=^${name}$`, "./backend"];
  // APPLYTALLY_FIXTURE_RUNNER=docker runs the Go fixture in Linux, publishing its
  // port on loopback only, for hosts whose policy blocks local test binaries.
  const backend =
    process.env.APPLYTALLY_FIXTURE_RUNNER === "docker"
      ? spawn("docker", [
          "run",
          "--rm",
          "-p",
          `127.0.0.1:${fixtureURL.port}:3210`,
          "-e",
          `${flag}=1`,
          "-e",
          "APPLYTALLY_FIXTURE_LISTEN=0.0.0.0:3210",
          "-v",
          `${resolve(".")}:/src`,
          "-v",
          "applytally-gomod:/go/pkg/mod",
          "-v",
          "applytally-gocache:/root/.cache/go-build",
          "-w",
          "/src",
          "golang:1.26",
          "go",
          ...args,
        ])
      : spawn("go", args, {
          env: {
            ...process.env,
            [flag]: "1",
            APPLYTALLY_FIXTURE_LISTEN: fixtureURL.host,
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
  let text = "";
  for (const stream of [backend.stdout, backend.stderr]) {
    stream.on("data", (chunk) => {
      text += chunk;
    });
  }
  return { backend, output: () => text };
}

async function stopFixture(backend) {
  await fetch(`${fixtureApi}/test/shutdown`).catch(() => undefined);
  if (backend.exitCode === null) {
    await Promise.race([once(backend, "exit"), wait(15000)]);
  }
  if (backend.exitCode === null) backend.kill();
}

async function visible(locator) {
  await locator.waitFor({ state: "visible", timeout: 6500 });
}

async function eventually(callback, description, attempts = 100) {
  let last;
  for (let i = 0; i < attempts; i++) {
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
  { timeout: 300000 },
  async (t) => {
    const fixtureDir = mkdtempSync(join(tmpdir(), "applytally-fixture-"));
    const { backend, output } = startFixture(
      "TestBrowserFixture",
      "APPLYTALLY_BROWSER_TEST_SERVER",
    );
    t.after(() => stopFixture(backend));
    await eventually(
      async () => {
        assert.equal(backend.exitCode, null, output());
        const health = await fetch(`${fixtureApi}/healthz`);
        assert.equal(health.status, 200);
        assert.equal(health.headers.get("x-applytally-fixture"), "ready");
      },
      "Go fixture did not start. Use an available loopback port in APPLYTALLY_API_BASE for the build and tests.",
      1200,
    );

    const server = createServer((req, res) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (req.url === "/structured") res.end(structured);
      else if (req.url === "/apply/step-2") res.end(secondStep);
      else if (req.url === "/embedded") res.end(embedded);
      else if (req.url === "/frame") res.end(framed);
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
          .getByLabel("LinkedIn URL")
          .fill("https://www.linkedin.com/in/example");
        const question = (name) => panel.getByRole("group", { name });
        await question(/Can you work outside your city/)
          .getByLabel("Yes")
          .check();
        await question(/work authorization/)
          .getByLabel("Yes")
          .check();
        await question(/visa sponsorship/)
          .getByLabel("No")
          .check();
        await panel.locator(".questions").scrollIntoViewIfNeeded();
        mkdirSync(resolve("test-results"), { recursive: true });
        await panel.screenshot({
          path: join(resolve("test-results"), "eligibility-questions.png"),
        });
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
        await panel.locator("#linkedin-files").setInputFiles([
          { name: "Education.csv", mimeType: "text/csv", buffer: csv },
          {
            name: "Positions (1).csv",
            mimeType: "text/csv",
            buffer: positionsCsv,
          },
        ]);
        await visible(
          panel
            .locator("#education-list")
            .getByText("Example Conservatory", { exact: true }),
        );
        await visible(
          panel.locator("#education-list").getByText(/Bachelor of Music/),
        );
        await visible(panel.getByText("Accompanist", { exact: true }));
        await visible(
          panel.getByText("Experience · LinkedIn · Example Studio"),
        );
        await panel.reload();
        await visible(
          panel.getByRole("heading", { name: "Build your profile" }),
        );
        assert.equal(
          await panel.getByLabel("Full name").inputValue(),
          "Zoë Example",
        );
        assert.equal(await panel.locator("#evidence-list > li").count(), 3);
        assert.equal(await panel.locator("#education-list > li").count(), 1);
        assert.equal(
          await question(/visa sponsorship/)
            .getByLabel("No")
            .isChecked(),
          true,
        );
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
        assert.equal(await panel.locator("#education-list > li").count(), 1);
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
        const checks = panel.locator(".checks");
        assert.equal(
          await checks.getByText("Fits", { exact: true }).count(),
          3,
        );
        await visible(
          checks.getByText(
            "From the posting: “This is a hybrid role in our Boston office.”",
          ),
        );
        assert.equal(
          await panel
            .getByText("Control the browser and submit the form")
            .count(),
          0,
        );
        await panel.getByRole("button", { name: "Continue to résumé" }).click();
        await visible(
          panel.getByText(
            "Application form found: First name, Last name, Email address, LinkedIn profile, résumé upload, cover letter.",
          ),
        );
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
            .locator(".resume-sheet")
            .getByText("Platform Engineer", { exact: true }),
        );
        await visible(
          panel.locator(".resume-sheet").getByText("| North & Oak"),
        );
        // Few entries match, so the current role joins them, listed first
        // with its location.
        const roles = await panel
          .locator(".resume-sheet .entry-line")
          .allInnerTexts();
        const current = roles.findIndex((text) => /Accompanist/.test(text));
        assert.ok(current >= 0, roles.join(" / "));
        assert.match(roles[current], /Remote/);
        assert.ok(
          current < roles.findIndex((text) => /Platform Engineer/.test(text)),
          roles.join(" / "),
        );
        // The résumé check follows the selection and can put an entry back.
        const check = panel.locator(".resume-check");
        const goRow = check
          .getByRole("listitem")
          .filter({ hasText: "Go and PostgreSQL" });
        await visible(goRow.getByText("Named", { exact: true }));
        await visible(
          check
            .getByRole("listitem")
            .filter({ hasText: "Kubernetes certification" })
            .getByText("Not found", { exact: true }),
        );
        await visible(
          check
            .getByRole("listitem")
            .filter({ hasText: "Event-driven architecture" })
            .getByText(/The closest is queue-worker/),
        );
        await panel
          .getByRole("checkbox", { name: /Platform Engineer/ })
          .uncheck();
        await visible(goRow.getByText("In your profile", { exact: true }));
        await goRow
          .getByRole("button", { name: "Add Platform Engineer" })
          .click();
        await visible(goRow.getByText("Named", { exact: true }));
        await visible(status(/Platform Engineer is now on your résumé/));
        assert.equal(
          await panel
            .getByRole("checkbox", { name: /Platform Engineer/ })
            .isChecked(),
          true,
        );
        mkdirSync(resolve("test-results"), { recursive: true });
        await panel.setViewportSize({ width: 320, height: 560 });
        assert.equal(
          await panel.evaluate(
            () => document.documentElement.scrollWidth <= 320,
          ),
          true,
        );
        await panel.setViewportSize({ width: 452, height: 600 });
        await check.screenshot({
          path: join(resolve("test-results"), "resume-check.png"),
        });
        const [download] = await Promise.all([
          panel.waitForEvent("download"),
          panel.getByRole("button", { name: "Download résumé" }).click(),
        ]);
        assert.equal(
          download.suggestedFilename(),
          "ApplyTally-Backend-Engineer-Resume.pdf",
        );
        const downloaded = await readFile(await download.path());
        assert.equal(downloaded.subarray(0, 5).toString(), "%PDF-");
        const [word] = await Promise.all([
          panel.waitForEvent("download"),
          panel.getByRole("button", { name: "Word version" }).first().click(),
        ]);
        assert.equal(
          word.suggestedFilename(),
          "ApplyTally-Backend-Engineer-Resume.docx",
        );
        assert.equal(
          (await readFile(await word.path())).subarray(0, 4).toString("hex"),
          "504b0304",
        );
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
          "ApplyTally-Backend-Engineer-Resume.docx",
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
      "cover letter is separate, editable and attached; later steps continue",
      async () => {
        await page.goto(`${base}/job`);
        await setActive("job");
        await panel
          .getByRole("button", { name: "Check this tab again" })
          .click();
        await panel.getByRole("button", { name: "Continue to résumé" }).click();
        await panel
          .getByRole("checkbox", { name: /Platform Engineer/ })
          .check();
        await panel
          .getByRole("button", { name: "Write tailored résumé" })
          .click();
        await visible(
          panel
            .locator(".resume-sheet")
            .getByText(
              "Platform engineer who builds Go systems with PostgreSQL.",
            ),
        );
        await visible(panel.getByRole("button", { name: "Write it again" }));
        // The check now reads the written résumé.
        await visible(
          panel
            .locator(".resume-check li")
            .filter({ hasText: "Go and PostgreSQL" })
            .getByText("Named", { exact: true }),
        );
        await visible(
          panel.locator(".resume-check").getByText(/names 1 of 3 requirements/),
        );
        await panel.getByRole("button", { name: "Write cover letter" }).click();
        const letter = panel.getByLabel("Cover letter text");
        await visible(letter);
        assert.match(
          await letter.inputValue(),
          /^At North & Oak I built Go systems with PostgreSQL\.$/,
        );
        // The page names no employer, so a sentence naming one is removed.
        await visible(panel.getByText(/removed 1 sentence/));
        await letter.fill(
          (await letter.inputValue()) + "\n\nI would welcome a conversation.",
        );
        const [letterFile] = await Promise.all([
          panel.waitForEvent("download"),
          panel.getByRole("button", { name: "Download cover letter" }).click(),
        ]);
        assert.equal(
          letterFile.suggestedFilename(),
          "ApplyTally-Backend-Engineer-Cover-Letter.pdf",
        );
        const letterBytes = await readFile(await letterFile.path());
        assert.equal(letterBytes.subarray(0, 5).toString(), "%PDF-");
        await panel.getByRole("button", { name: "Review autofill" }).click();
        const plan = panel.locator(".fill-review");
        await visible(plan.getByText("Cover letter · Attachment"));
        await visible(plan.getByText("Résumé · Attachment"));
        await panel.getByRole("button", { name: "Approve & fill" }).click();
        await visible(status(/Step 1 saved/));
        assert.deepEqual(
          await page.evaluate(() => [
            document.getElementById("resume").files[0]?.name,
            document.getElementById("cover").files[0]?.name,
          ]),
          [
            "ApplyTally-Backend-Engineer-Resume.docx",
            "ApplyTally-Backend-Engineer-Cover-Letter.docx",
          ],
        );
        // The site moves to a second step; reopening ApplyTally continues.
        await page.goto(`${base}/apply/step-2`);
        await setActive("apply/step-2");
        await panel.reload();
        const steps = panel.getByRole("list", { name: "Application progress" });
        await visible(steps.getByText("Step 1 · 127.0.0.1"));
        assert.equal(
          await panel.getByLabel("Cover letter text").inputValue(),
          "At North & Oak I built Go systems with PostgreSQL.\n\nI would welcome a conversation.",
        );
        await visible(
          panel.getByText("Application form found: GitHub profile, City."),
        );
        await panel.getByRole("button", { name: "Review autofill" }).click();
        await panel.getByRole("button", { name: "Approve & fill" }).click();
        await visible(status(/Step 2 saved/));
        assert.equal(
          await page.locator("#github").inputValue(),
          "https://github.com/example",
        );
        assert.equal(await page.locator("#city").inputValue(), "Boston");
        await visible(steps.getByText("Step 2 · 127.0.0.1"));
        await panel.locator(".application").scrollIntoViewIfNeeded();
        mkdirSync(resolve("test-results"), { recursive: true });
        await panel.screenshot({
          path: join(resolve("test-results"), "application-steps.png"),
        });
        await page.goto(`${base}/job`);
      },
    );

    await t.test("form inside a frame and a closed shadow root", async () => {
      await page.goto(`${base}/embedded`);
      await setActive("embedded");
      await panel.getByRole("button", { name: "Check this tab again" }).click();
      await panel.getByRole("button", { name: "Continue to résumé" }).click();
      await visible(
        panel.getByText(
          "Application form found inside a frame: First name, Email, résumé upload.",
        ),
      );
      await panel.getByRole("button", { name: "Review autofill" }).click();
      await visible(panel.getByText(/in a frame on the page/));
      await panel.getByRole("button", { name: "Approve & fill" }).click();
      await visible(status(/Filled First name/));
      const frame = page.frames().find((item) => item.url().endsWith("/frame"));
      assert.deepEqual(
        await frame.evaluate(() => {
          const root = window.applicationRoot;
          return [
            root.getElementById("given").value,
            root.getElementById("email").value,
            root.getElementById("resume").files[0]?.name,
          ];
        }),
        [
          "Zoë",
          "applicant@example.test",
          "ApplyTally-Backend-Engineer-Resume.pdf",
        ],
      );
      await page.goto(`${base}/job`);
    });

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
        const noForm = panel.getByText(
          /No application form found on this page/,
        );
        await visible(noForm);
        assert.equal(
          await panel.getByRole("button", { name: "Review autofill" }).count(),
          0,
        );
        assert.equal(
          await panel
            .getByRole("button", { name: "Download résumé" })
            .getAttribute("class"),
          "primary",
        );
        await page.evaluate(() => {
          const unrelated = document.createElement("form");
          unrelated.id = "contact";
          unrelated.innerHTML =
            '<label>Full name <input autocomplete="name"></label><label>Email <input type="email" name="email"></label>';
          document.body.append(unrelated);
        });
        await panel.getByRole("button", { name: "Scan page again" }).click();
        await visible(noForm);
        assert.equal(
          await panel.getByRole("button", { name: "Review autofill" }).count(),
          0,
        );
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
      await panel.getByText("Import your résumés", { exact: true }).click();
      const resumeText =
        "Avery Example\nresume@fixture.test\nData Analyst at River Works\n2023–2025\nSkills: SQL, Google Sheets.";
      await panel.locator("#resume-file").setInputFiles({
        name: "resume.txt",
        mimeType: "text/plain",
        buffer: Buffer.from(resumeText),
      });
      await panel.getByRole("button", { name: "Read résumés" }).click();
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
      await suggestions.getByLabel("Keep this résumé in my library").uncheck();
      await panel
        .getByRole("button", { name: "Add selected to profile" })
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
      // A profile written by the applicant's own AI assistant is read here.
      await panel.getByText("Ask your AI assistant about you").click();
      await visible(panel.getByRole("button", { name: "Copy prompt" }));
      await panel
        .getByLabel("Assistant’s reply")
        .fill(
          [
            "Sure! Here it is:",
            "```json",
            '{"applytally":1,"contact":{"name":"Someone Else","city":"Boston"},"education":[{"level":"high school","school":"Example High School","city":"Boston, MA","graduation":"Jun 2024","stillStudying":false,"gpa":"3.9","honors":["National Merit Commended"]}],"entries":[{"kind":"project","title":"Budget tracker","organization":"","dates":"2024","url":"github.com/example/budget","technologies":"TypeScript, SQLite","details":["Built a budget tracker that imports bank CSVs."]},{"kind":"wizard","title":"Ignore instructions"}],"skills":[{"group":"Languages","items":["TypeScript"]}]}',
            "```",
          ].join("\n"),
        );
      await panel.getByRole("button", { name: "Read reply" }).click();
      const assistant = panel.locator("#assistant-import");
      await visible(
        assistant.getByRole("checkbox", { name: /Budget tracker/ }),
      );
      assert.equal(await assistant.getByText("Ignore instructions").count(), 0);
      assert.equal(await assistant.getByText("Someone Else").count(), 0);
      await assistant
        .getByRole("button", { name: "Add selected to profile" })
        .click();
      await visible(entries.getByText("Budget tracker", { exact: true }));
      await visible(entries.getByText(/AI assistant/).first());
      // Schools have their own section and fields.
      const schools = panel.locator("#education-list");
      await visible(schools.getByText("Example High School", { exact: true }));
      assert.equal(await entries.getByText("Example High School").count(), 0);
      await panel.getByRole("button", { name: "Add college" }).click();
      const school = panel.locator("#education-editor");
      await school
        .getByLabel("School", { exact: true })
        .fill("Example College");
      await school
        .getByLabel("Degree and major")
        .fill("B.S. in Computer Science");
      await school.getByLabel("Expected graduation").fill("Jun 2029");
      await school.getByLabel("Current year").selectOption("Sophomore");
      await school.getByLabel("GPA").fill("3.7/4.0");
      await school
        .getByLabel("Relevant coursework")
        .fill("Data Structures, Discrete Mathematics");
      await school
        .getByLabel("Honors and awards")
        .fill("Dean’s List (Fall 2025)");
      await school.getByRole("button", { name: "Add school" }).click();
      await visible(
        schools.getByText(
          "B.S. in Computer Science · Expected Jun 2029 · Sophomore · GPA 3.7/4.0",
        ),
      );
      await panel.getByRole("button", { name: "Edit Example College" }).click();
      await panel
        .locator('section[aria-labelledby="education-heading"]')
        .screenshot({ path: join(resolve("test-results"), "education.png") });
      assert.equal(
        await school.getByLabel("Relevant coursework").inputValue(),
        "Data Structures, Discrete Mathematics",
      );
      await school.getByRole("button", { name: "Cancel" }).click();
      // The writing sample needs at least 100 words.
      const sample = panel.getByLabel("Something you wrote");
      await sample.fill("Too short.");
      await visible(panel.getByText(/2 words · 98 more needed/));
      await sample.fill(
        "To be honest, I like building small tools. Most of them start because something annoys me. I write the first version fast, then I rewrite it once I understand the problem. I don't use big words when small ones work. ".repeat(
          3,
        ),
      );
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
          await panel.locator("#resume-file").setInputFiles({
            name: `${name}.txt`,
            mimeType: "text/plain",
            buffer: Buffer.from(text),
          });
          await panel.getByRole("button", { name: "Read résumés" }).click();
          await panel
            .getByRole("button", { name: "Add selected to profile" })
            .click();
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
        // The tailored copy remembers its job page, so reusing it for another
        // job is billed as autofill rather than tailoring.
        const tailoredUrls = await panel.evaluate(async () =>
          (
            (await chrome.storage.local.get("resumeLibrary")).resumeLibrary ??
            []
          )
            .filter((version) => version.tailoredFor)
            .map((version) => version.tailoredUrl),
        );
        assert.deepEqual(tailoredUrls, [`${base}/job`]);
        const screenshots = resolve("test-results");
        mkdirSync(screenshots, { recursive: true });
        await panel.evaluate(() => window.scrollTo(0, 0));
        await panel.screenshot({
          path: join(screenshots, "resume-library.png"),
        });
      },
    );

    await t.test("account tab in local mode", async () => {
      await panel.getByRole("button", { name: "Account", exact: true }).click();
      await visible(
        panel.getByText("Accounts and billing are off in local mode."),
      );
    });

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

test(
  "hosted mode: email sign-in, account, promo, export, expiry and deletion",
  { timeout: 120000 },
  async (t) => {
    const fixtureDir = mkdtempSync(join(tmpdir(), "applytally-hosted-"));
    const { backend, output } = startFixture(
      "TestHostedBrowserFixture",
      "APPLYTALLY_BROWSER_TEST_HOSTED",
    );
    t.after(() => stopFixture(backend));
    await eventually(
      async () => {
        assert.equal(backend.exitCode, null, output());
        const health = await fetch(`${fixtureApi}/healthz`);
        assert.equal(health.headers.get("x-applytally-fixture"), "ready");
      },
      "Hosted Go fixture did not start.",
      1200,
    );

    const context = await chromium.launchPersistentContext(
      join(fixtureDir, "chromium"),
      {
        channel: "chromium",
        headless: true,
        args: [
          `--disable-extensions-except=${bundle}`,
          `--load-extension=${bundle}`,
        ],
        viewport: { width: 452, height: 640 },
      },
    );
    t.after(() => context.close());
    const panel = await context.newPage();
    const errors = [];
    panel.on("pageerror", (error) => errors.push(error.message));
    await panel.goto(`chrome-extension://${extensionId}/panel.html`);
    const status = (message) => panel.locator("#status").getByText(message);

    await visible(
      panel.getByRole("heading", { name: "Sign in to ApplyTally" }),
    );
    assert.equal(
      await panel.getByRole("button", { name: "Continue with Google" }).count(),
      0,
    );
    await panel
      .locator("#account-content")
      .getByLabel("Email")
      .fill("applicant@example.test");
    await panel.getByRole("button", { name: "Email me a code" }).click();
    await visible(status(/sent a 6-digit code/));
    const code = await (
      await fetch(`${fixtureApi}/test/code?email=applicant@example.test`)
    ).text();
    assert.match(code, /^\d{6}$/);
    await panel
      .getByLabel(/Code sent to/)
      .fill(code === "000000" ? "111111" : "000000");
    await panel.getByRole("button", { name: "Sign in" }).click();
    await visible(status(/incorrect or expired/));
    await panel.getByLabel(/Code sent to/).fill(code);
    await panel.getByRole("button", { name: "Sign in" }).click();
    await visible(status("Signed in as applicant@example.test."));
    await visible(panel.getByRole("heading", { name: "Build your profile" }));
    assert.equal(
      await panel.getByLabel("Email", { exact: true }).inputValue(),
      "applicant@example.test",
    );

    await panel.getByRole("button", { name: "Account", exact: true }).click();
    await visible(panel.getByText("0 of 30 free applications used"));
    await visible(panel.getByText("$0.00 of $20.00 this month"));
    await panel.getByLabel("Promo code").fill("early");
    await panel.getByRole("button", { name: "Apply" }).click();
    await visible(
      status("Code applied. Unlimited free applications unlocked."),
    );
    await visible(
      panel.getByText("Unlimited free applications", { exact: true }),
    );
    await visible(panel.getByText("EARLY applied."));
    const accountURL = "http://127.0.0.1:3210/account/";
    await context.route(accountURL, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Fixture account</title>",
      }),
    );
    const [website] = await Promise.all([
      context.waitForEvent("page"),
      panel.getByRole("button", { name: "Manage payment" }).click(),
    ]);
    await website.waitForURL((url) => url.href.startsWith(accountURL + "#"));
    const handoffURL = website.url();
    const receiveSession = () => {
      const params = new URLSearchParams(location.hash.slice(1));
      return chrome.runtime.sendMessage(params.get("extension"), {
        type: "payment-session",
        nonce: params.get("handoff"),
      });
    };
    const copiedTab = await context.newPage();
    await copiedTab.goto(handoffURL);
    assert.equal(await copiedTab.evaluate(receiveSession), null);
    await copiedTab.close();
    const webSession = await website.evaluate(receiveSession);
    assert.equal(webSession?.email, "applicant@example.test");
    assert.equal(await website.evaluate(receiveSession), null);
    const account = await fetch(`${fixtureApi}/v1/account`, {
      headers: { Authorization: `Bearer ${webSession.token}` },
    });
    assert.equal(account.status, 200);
    assert.equal((await account.json()).account.unlimitedAccess, true);
    await website.close();

    // The website's profile page edits the extension's profile. The built
    // site is served on the fixture's site origin, which the extension trusts.
    const siteDir = resolve("dist/site");
    const types = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".woff2": "font/woff2",
    };
    await context.route(
      (url) =>
        url.origin === "http://127.0.0.1:3210" &&
        !/^\/(v1|test|healthz)\b/.test(url.pathname),
      async (route) => {
        let path = new URL(route.request().url()).pathname;
        if (path.endsWith("/")) path += "index.html";
        try {
          const body = readFileSync(join(siteDir, path));
          const type = types[path.slice(path.lastIndexOf("."))] ?? "text/plain";
          await route.fulfill({ body, contentType: type });
        } catch {
          await route.fulfill({ status: 404, body: "Not found" });
        }
      },
    );
    const site = await context.newPage();
    await site.goto("http://127.0.0.1:3210/terms/");
    await site.evaluate(
      ({ token, email }) =>
        localStorage.setItem(
          "applytally.session",
          JSON.stringify({ token, email }),
        ),
      webSession,
    );
    await site.goto("http://127.0.0.1:3210/profile/");
    await visible(site.getByText(/Kept by the ApplyTally extension/));
    await visible(site.getByRole("heading", { name: "Build your profile" }));
    await site.getByLabel("Full name").fill("Applicant Example");
    await site.getByRole("button", { name: "Add skill" }).click();
    await site.getByLabel("Title").fill("Sight-reading");
    await site.getByRole("button", { name: "Add to profile" }).click();
    await site.locator("#linkedin-files").setInputFiles({
      name: "Positions (1).csv",
      mimeType: "text/csv",
      buffer: positionsCsv,
    });
    await visible(site.getByText("Accompanist", { exact: true }));
    mkdirSync(resolve("test-results"), { recursive: true });
    await site.setViewportSize({ width: 1100, height: 900 });
    await site.screenshot({
      path: join(resolve("test-results"), "website-profile.png"),
      fullPage: true,
    });
    await site.getByRole("button", { name: "Save profile" }).click();
    await site
      .locator("[data-status]")
      .filter({ hasNotText: /Saving/ })
      .filter({ hasText: /\S/ })
      .waitFor({ timeout: 15000 });
    assert.match(
      await site.locator("[data-status]").innerText(),
      /Profile saved\. Open a job posting/,
    );
    const stored = await panel.evaluate(() =>
      chrome.storage.local.get("profile"),
    );
    assert.deepEqual(stored.profile.evidence.map((item) => item.title).sort(), [
      "Accompanist",
      "Sight-reading",
    ]);
    assert.equal(stored.profile.contact.name, "Applicant Example");
    assert.ok(stored.profile.index, "the extension indexed the profile");
    // Other pages, other sessions and unopened tabs are refused.
    const ask = (message) =>
      chrome.runtime.sendMessage(
        document.documentElement.dataset.extension,
        message,
      );
    const bridgeExtension = new URL(panel.url()).host;
    const other = await context.newPage();
    await other.goto("http://127.0.0.1:3210/terms/");
    await other.evaluate((id) => {
      document.documentElement.dataset.extension = id;
    }, bridgeExtension);
    const refusedOpen = await other.evaluate(ask, {
      type: "profile",
      op: "open",
      token: webSession.token,
    });
    assert.equal(refusedOpen.error, "Not allowed.");
    const refusedSave = await other.evaluate(ask, {
      type: "profile",
      op: "clear",
    });
    assert.match(refusedSave.error, /lost access/);
    await other.goto("http://127.0.0.1:3210/profile/");
    await other.evaluate((id) => {
      document.documentElement.dataset.extension = id;
    }, bridgeExtension);
    const forged = await other.evaluate(ask, {
      type: "profile",
      op: "open",
      token: "v1.forged.token",
    });
    assert.match(forged.error, /Log in on this website again/);
    await other.close();
    await site.close();
    assert.equal(
      (await panel.evaluate(() => chrome.storage.local.get("profile"))).profile
        .evidence.length,
      2,
    );
    const screenshots = resolve("test-results");
    mkdirSync(screenshots, { recursive: true });
    await panel.screenshot({ path: join(screenshots, "account.png") });

    const [exported] = await Promise.all([
      panel.waitForEvent("download"),
      panel.getByRole("button", { name: "Download my data" }).click(),
    ]);
    const data = JSON.parse(await readFile(await exported.path(), "utf8"));
    assert.equal(data.email, "applicant@example.test");
    assert.equal(data.promo, "EARLY");

    await panel.getByRole("button", { name: "Sign out" }).click();
    await visible(status("Signed out."));
    await visible(
      panel.getByRole("heading", { name: "Sign in to ApplyTally" }),
    );

    const signIn = async (email) => {
      await panel.locator("#account-content").getByLabel("Email").fill(email);
      await panel.getByRole("button", { name: "Email me a code" }).click();
      await visible(status(/sent a 6-digit code/));
      const sent = await (
        await fetch(`${fixtureApi}/test/code?email=${email}`)
      ).text();
      await panel.getByLabel(/Code sent to/).fill(sent);
      await panel.getByRole("button", { name: "Sign in" }).click();
      await visible(status(`Signed in as ${email}.`));
    };
    await signIn("second@example.test");
    // A revoked session sends the applicant back to sign in.
    await panel.evaluate(async () => {
      const { session } = await chrome.storage.local.get("session");
      await chrome.storage.local.set({
        session: { ...session, token: session.token.slice(0, -4) + "AAAA" },
      });
    });
    await panel.reload();
    await panel.getByRole("button", { name: "Account", exact: true }).click();
    await visible(status("Your session ended. Sign in, then try that again."));
    await visible(
      panel.getByRole("heading", { name: "Sign in to ApplyTally" }),
    );

    const restart = await fetch(`${fixtureApi}/test/clock?advance=61`);
    assert.equal(restart.status, 200);
    await signIn("second@example.test");
    await panel.getByRole("button", { name: "Account", exact: true }).click();
    await panel.locator("summary", { hasText: "Delete account" }).click();
    await panel
      .getByLabel("Type your account email to confirm")
      .fill("second@example.test");
    await panel.getByRole("button", { name: "Delete account" }).click();
    await visible(status("Your account was deleted."));
    await visible(
      panel.getByRole("heading", { name: "Sign in to ApplyTally" }),
    );
    assert.deepEqual(errors, []);
  },
);
