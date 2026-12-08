// Captures the real extension against the synthetic Go fixture and a fictional
// job page, then frames the captures as 1280×800 store screenshots.
// Usage: APPLYTALLY_FIXTURE_RUNNER=docker node scripts/store-screenshots.mjs
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

const api = "http://127.0.0.1:3210";
const bundle = resolve("dist/extension");
const out = resolve("store-assets/screenshots");
const work = mkdtempSync(join(tmpdir(), "applytally-shots-"));
mkdirSync(out, { recursive: true });

const fixture = spawn("docker", [
  "run",
  "--rm",
  "-p",
  "127.0.0.1:3210:3210",
  "-e",
  "APPLYTALLY_BROWSER_TEST_SERVER=1",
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
  "test",
  "-count=1",
  "-run=^TestBrowserFixture$",
  "./backend",
]);
const stop = async () => {
  await fetch(`${api}/test/shutdown`).catch(() => undefined);
  await Promise.race([once(fixture, "exit"), wait(15000)]);
};
for (let i = 0; ; i++) {
  try {
    if ((await fetch(`${api}/healthz`)).ok) break;
  } catch {}
  if (i > 600) throw new Error("fixture did not start");
  await wait(250);
}

// A fictional employer. The qualification lines match the fixture's model output.
const jobPage = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Backend Engineer · Northstar</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.55 "Segoe UI", system-ui, sans-serif; color: #1f2430; background: #f4f5f7; }
  header { display: flex; align-items: center; gap: 10px; padding: 14px 28px; background: #0f3d3e; color: #fff; }
  header b { font-size: 17px; letter-spacing: .02em; }
  header span { opacity: .7; font-size: 13px; }
  .dot { width: 22px; height: 22px; border-radius: 50%; background: radial-gradient(circle at 35% 35%, #f9d46b, #e0962c); }
  main { max-width: 470px; margin: 0 0 0 28px; padding: 26px 0 60px; }
  h1 { margin: 0 0 4px; font-size: 30px; line-height: 1.15; }
  .meta { color: #5b6272; margin: 0 0 18px; }
  .tags { display: flex; gap: 8px; margin-bottom: 18px; }
  .tags span { background: #e3efe9; color: #0f3d3e; border-radius: 999px; padding: 3px 10px; font-size: 13px; }
  h2 { font-size: 17px; margin: 22px 0 6px; }
  p { margin: 0 0 8px; }
  ul { margin: 0; padding-left: 20px; }
  form { margin-top: 26px; background: #fff; border: 1px solid #dfe2e8; border-radius: 10px; padding: 20px; }
  label { display: block; font-size: 13px; font-weight: 600; color: #3b4252; margin-bottom: 12px; }
  input { display: block; width: 100%; margin-top: 5px; padding: 9px 11px; font: 15px "Segoe UI", sans-serif; border: 1px solid #c8ccd6; border-radius: 6px; background: #fff; }
  input[type=file] { padding: 7px; background: #f8f9fb; }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  button { margin-top: 6px; padding: 10px 18px; border: 0; border-radius: 6px; background: #0f3d3e; color: #fff; font-weight: 600; font-size: 15px; }
</style>
<header><span class="dot"></span><b>Northstar</b><span>Careers</span></header>
<main>
  <h1>Backend Engineer</h1>
  <p class="meta">Northstar · Boston · Full time</p>
  <div class="tags"><span>Platform team</span><span>Hybrid</span></div>
  <section id="job-description">
    <p>Northstar builds routing software for regional freight carriers. Join the platform team that keeps shipments moving.</p>
    <h2>Qualifications</h2>
    <p>Go and PostgreSQL</p>
    <p>Event-driven architecture</p>
    <p>Kubernetes certification</p>
    <h2>Where you'll work</h2>
    <p>This is a hybrid role in our Boston office.</p>
    <p>We are unable to sponsor work visas for this role.</p>
  </section>
  <form id="job-application" aria-label="Application form">
    <h2 style="margin-top:0">Apply for this job</h2>
    <div class="row">
      <label>First name <input autocomplete="given-name" id="given"></label>
      <label>Last name <input autocomplete="family-name" id="family"></label>
    </div>
    <label>Email <input type="email" id="email"></label>
    <div class="row">
      <label>Phone <input type="tel" id="phone"></label>
      <label>City <input id="city"></label>
    </div>
    <label>LinkedIn profile <input type="url" id="linkedin"></label>
    <label>GitHub <input type="url" id="github"></label>
    <label>Résumé <input id="resume" type="file" accept=".pdf,.docx"></label>
    <label>Cover letter <input id="cover" type="file" accept=".pdf,.docx"></label>
    <button>Submit application</button>
  </form>
</main>
<script>document.addEventListener("submit", (e) => e.preventDefault());</script></html>`;

const site = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(jobPage);
});
site.listen(0, "127.0.0.1");
await once(site, "listening");
const jobURL = `http://127.0.0.1:${site.address().port}/careers/backend-engineer`;

const context = await chromium.launchPersistentContext(join(work, "profile"), {
  channel: "chromium",
  headless: true,
  args: [`--disable-extensions-except=${bundle}`, `--load-extension=${bundle}`],
  viewport: { width: 860, height: 700 },
  deviceScaleFactor: 2,
  acceptDownloads: true,
});
let worker = context.serviceWorkers()[0];
worker ??= await context.waitForEvent("serviceworker");
const extensionId = new URL(worker.url()).host;
const page = context.pages()[0];
await page.goto(jobURL);
const panel = await context.newPage();
await panel.setViewportSize({ width: 420, height: 900 });
await panel.goto(`chrome-extension://${extensionId}/panel.html`);

const contact = {
  name: "Maya Okafor",
  email: "maya.okafor@example.com",
  phone: "+1 617 555 0142",
  location: "Boston",
  github: "https://github.com/mayaokafor",
  linkedin: "https://www.linkedin.com/in/mayaokafor",
  website: "",
};
const evidence = [
  {
    id: "e1",
    kind: "experience",
    source: "manual",
    title: "Platform Engineer",
    organization: "North & Oak",
    dates: "2022 – Present",
    detail:
      "Built Go systems with PostgreSQL. Moved order intake to a queue-based pipeline.",
    url: "",
  },
  {
    id: "e2",
    kind: "project",
    source: "github",
    title: "queue-worker",
    organization: "",
    dates: "",
    detail:
      "Implemented asynchronous message processing with retries and dead-letter queues.",
    url: "https://github.com/mayaokafor/queue-worker",
  },
  {
    id: "e3",
    kind: "education",
    source: "linkedin",
    title: "B.S. Computer Science",
    organization: "Northeastern University",
    dates: "2016 – 2020",
    detail: "",
    url: "",
  },
  {
    id: "e4",
    kind: "skill",
    source: "manual",
    title: "Terraform",
    organization: "",
    dates: "",
    detail: "",
    url: "",
  },
];
await panel.evaluate(
  async ({ api, contact, evidence }) => {
    const index = await (
      await fetch(`${api}/v1/index`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ evidence }),
      })
    ).json();
    await chrome.storage.local.set({
      profile: {
        contact,
        evidence,
        index,
        eligibility: {
          flexibleLocation: "no",
          workAuthorization: "yes",
          needsSponsorship: "no",
        },
      },
    });
  },
  { api, contact, evidence },
);
await panel.reload();

const shots = {};
async function capturePanel(name, selector) {
  // The fixture serves the page from loopback; show the address bar's site.
  await panel.evaluate(() => {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (node.textContent.includes("127.0.0.1"))
        node.textContent = node.textContent.replaceAll(
          "127.0.0.1",
          "careers.northstar.example",
        );
    document
      .querySelectorAll("textarea")
      .forEach((area) => (area.scrollTop = 0));
  });
  await panel.evaluate(() => window.scrollTo(0, 0));
  await wait(200);
  const header = await panel.evaluate(() => {
    const bar = document.querySelector("header, nav, .masthead, .top");
    return Math.ceil(bar ? bar.getBoundingClientRect().bottom : 60);
  });
  const offset = selector
    ? await panel.evaluate((s) => {
        const node = document.querySelector(s);
        return Math.max(
          0,
          Math.floor(node.getBoundingClientRect().top + window.scrollY - 12),
        );
      }, selector)
    : 0;
  const file = join(work, `${name}.png`);
  await panel.screenshot({ path: file, fullPage: true });
  shots[name] = { file, header, offset };
}
async function capturePage(name, selector) {
  await page.bringToFront();
  if (selector)
    await page.evaluate(
      (s) => document.querySelector(s).scrollIntoView({ block: "start" }),
      selector,
    );
  else await page.evaluate(() => window.scrollTo(0, 0));
  await wait(200);
  const file = join(work, `${name}.png`);
  await page.screenshot({ path: file });
  shots[name] = { file };
}

await capturePage("pageTop");
await page.bringToFront();
await panel.getByRole("button", { name: "Check fit", exact: true }).click();
await panel.getByText("80/100", { exact: true }).waitFor();
await capturePanel("fit");

await panel.getByRole("button", { name: "Continue to résumé" }).click();
await panel.getByText(/Application form found/).waitFor();
await panel.getByRole("button", { name: "Write cover letter" }).click();
const letter = panel.getByLabel("Cover letter text");
await letter.waitFor();
await letter.fill(
  [
    "I would like to join Northstar as a Backend Engineer on the platform team.",
    "At North & Oak I built Go systems with PostgreSQL and moved our order intake to a queue-based pipeline, so carriers saw new loads without delay.",
    "In my queue-worker project I implemented asynchronous message processing with retries and dead-letter queues, the same event-driven patterns your posting describes.",
    "I would welcome the chance to talk about how I can help keep Northstar's shipments moving.",
  ].join("\n\n"),
);
await panel.locator("#letter-heading").click();
await capturePanel("letter", ".letter");

await page.bringToFront();
await panel.getByRole("button", { name: "Review autofill" }).click();
await panel.locator(".fill-review").waitFor();
await capturePanel("approval", ".fill-review");
await capturePage("pageForm", "#job-application");

await page.bringToFront();
await panel.getByRole("button", { name: "Approve & fill" }).click();
await panel
  .locator("#status")
  .getByText(/Filled First name/)
  .waitFor();
await capturePage("pageFilled", "#job-application");
await capturePanel("filled", ".application");

await panel.getByRole("button", { name: "Profile", exact: true }).click();
await panel.locator(".questions").waitFor();
await capturePanel("questions", "#eligibility-heading");

await context.close();
site.close();
await stop();

// Frames: navy field, headline, a browser window with the page, the panel open over it.
const fonts = pathToFileURL(resolve("site/fonts")).href;
const mark = readFileSync(resolve("site/mark.svg"), "utf8");
const img = (name) => pathToFileURL(shots[name].file).href;
const frames = [
  {
    file: "1-fit-check.png",
    kicker: "Fit check",
    title: "Know if a job is for you before you apply.",
    body: "ApplyTally scores your experience against the posting and checks location, work authorization and visa sponsorship.",
    page: "pageTop",
    panel: "fit",
  },
  {
    file: "2-review-autofill.png",
    kicker: "Autofill you approve",
    title: "See every field before it’s filled.",
    body: "Name, email, phone, city, LinkedIn, GitHub, your résumé and cover letter. Nothing goes in until you approve.",
    page: "pageForm",
    panel: "approval",
  },
  {
    file: "3-filled.png",
    kicker: "You stay in control",
    title: "Filled in seconds. Sent only by you.",
    body: "Passwords, consent boxes, demographic and visa questions are never touched. Multistep forms pick up where you left off.",
    page: "pageFilled",
    panel: "filled",
  },
  {
    file: "4-cover-letter.png",
    kicker: "Cover letters",
    title: "A cover letter written for this job.",
    body: "Drafted from the experience you choose, yours to edit, and attached separately from your résumé.",
    page: "pageTop",
    panel: "letter",
  },
  {
    file: "5-eligibility.png",
    kicker: "Your profile",
    title: "Tell it what matters once.",
    body: "Three questions about location, work authorization and sponsorship decide whether a job fits. They never go into applications.",
    page: "pageTop",
    panel: "questions",
  },
];

const composer = await chromium.launch({ channel: "chromium", headless: true });
const sheet = await composer.newPage({
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: 1,
});
for (const frame of frames) {
  const shot = shots[frame.panel];
  const html = `<!doctype html><html><meta charset="utf-8"><style>
@font-face { font-family: "Barlow Condensed"; font-weight: 700; src: url("${fonts}/barlow-condensed-latin-700-normal.woff2"); }
@font-face { font-family: "Barlow Condensed"; font-weight: 500; src: url("${fonts}/barlow-condensed-latin-500-normal.woff2"); }
@font-face { font-family: "Barlow"; font-weight: 400; src: url("${fonts}/barlow-latin-400-normal.woff2"); }
@font-face { font-family: "Courier Prime"; font-weight: 400; src: url("${fonts}/courier-prime-latin-400-normal.woff2"); }
* { box-sizing: border-box; margin: 0; }
body { width: 1280px; height: 800px; overflow: hidden; background: #1c2a6b; color: #fbf9f1; font-family: Barlow, sans-serif; position: relative; }
body::before { content: ""; position: absolute; inset: 0; background-image: radial-gradient(rgba(251,249,241,.07) 1px, transparent 1px); background-size: 18px 18px; }
.copy { position: absolute; left: 64px; top: 0; bottom: 0; width: 330px; display: flex; flex-direction: column; justify-content: center; }
.brand { display: flex; align-items: center; gap: 10px; font: 700 22px "Barlow Condensed"; letter-spacing: .02em; position: absolute; top: 56px; left: 0; }
.brand svg { width: 34px; height: 34px; }
.kicker { font: 400 15px "Courier Prime"; color: #f6d84a; letter-spacing: .04em; margin-bottom: 14px; }
h1 { font: 700 54px/1 "Barlow Condensed"; letter-spacing: -.005em; text-wrap: balance; }
h1 + p { margin-top: 20px; font-size: 18px; line-height: 1.5; color: #d9dcef; text-wrap: pretty; }
.rule { width: 64px; height: 6px; background: #f6d84a; margin-top: 26px; }
.window { position: absolute; left: 430px; top: 64px; width: 860px; height: 700px; background: #fff; border-radius: 12px 0 0 12px; overflow: hidden; box-shadow: 0 30px 60px rgba(5,10,40,.45); }
.chrome { height: 44px; background: #e9ebf1; display: flex; align-items: center; gap: 8px; padding: 0 16px; }
.chrome i { width: 11px; height: 11px; border-radius: 50%; background: #c6cad6; }
.chrome .url { margin-left: 14px; flex: 0 1 420px; height: 26px; border-radius: 13px; background: #fff; font: 13px "Segoe UI", sans-serif; color: #5b6272; display: flex; align-items: center; padding: 0 14px; }
.chrome .ext { margin-left: auto; margin-right: 26px; width: 26px; height: 26px; border-radius: 6px; background: #1c2a6b; display: grid; place-items: center; outline: 2px solid #f6d84a; outline-offset: 2px; }
.chrome .ext svg { width: 18px; height: 18px; }
.page { position: absolute; top: 44px; left: 0; width: 860px; height: 656px; background: url("${img(frame.page)}") top left / 860px auto no-repeat; }
.popup { position: absolute; left: 812px; top: 100px; width: 420px; height: 664px; overflow: hidden; background: #fbf9f1; border-radius: 8px; box-shadow: 0 24px 48px rgba(5,10,40,.4), 0 0 0 1px rgba(5,10,40,.12); }
.popup .head { position: absolute; top: 0; left: 0; width: 420px; height: ${shot.header}px; background: url("${pathToFileURL(shot.file).href}") top left / 420px auto no-repeat; z-index: 1; }
.popup .body { position: absolute; top: ${shot.header}px; left: 0; width: 420px; bottom: 0; background: url("${pathToFileURL(shot.file).href}") 0 -${shot.offset ? shot.offset : shot.header}px / 420px auto no-repeat; }
</style>
<div class="copy">
  <div class="brand">${mark}ApplyTally</div>
  <p class="kicker">${frame.kicker}</p>
  <h1>${frame.title}</h1>
  <p>${frame.body}</p>
  <div class="rule"></div>
</div>
<div class="window">
  <div class="chrome"><i></i><i></i><i></i><div class="url">careers.northstar.example/backend-engineer</div><div class="ext">${mark}</div></div>
  <div class="page"></div>
</div>
<div class="popup"><div class="head"></div><div class="body"></div></div>
</html>`;
  const htmlFile = join(work, `${frame.file}.html`);
  writeFileSync(htmlFile, html);
  await sheet.goto(pathToFileURL(htmlFile).href);
  await sheet.evaluate(() => document.fonts.ready);
  await sheet.screenshot({ path: join(out, frame.file) });
  console.log(join(out, frame.file));
}
await composer.close();
