// Firefox build: installs dist/firefox into a real Firefox through WebDriver
// BiDi and exercises the paths that differ from Chrome: page-mark binding for
// autofill, and the website relay that replaces externally_connectable for
// the payment tab and the profile page.
//
// Needs Firefox 140+ (FIREFOX_BIN, or the default install path). Skipped when
// Firefox is not installed. Playwright's Firefox cannot open extension pages,
// so this suite uses Puppeteer's BiDi driver and Firefox's own debugger to let
// the add-on open its panel.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import puppeteer from "puppeteer-core";

const firefoxBin =
  process.env.FIREFOX_BIN ??
  (process.platform === "win32"
    ? "C:/Program Files/Mozilla Firefox/firefox.exe"
    : process.platform === "darwin"
      ? "/Applications/Firefox.app/Contents/MacOS/firefox"
      : "/usr/bin/firefox");
const skip = existsSync(firefoxBin)
  ? false
  : `Firefox not found at ${firefoxBin}; set FIREFOX_BIN.`;

// The add-on and website use 127.0.0.1:3210. A proxy there serves the built
// website and forwards the API to the Go fixture on 3211.
const site = "http://127.0.0.1:3210";
const fixtureApi = "http://127.0.0.1:3211";
const addon = resolve("dist/firefox");
const geckoId = existsSync(join(addon, "manifest.json"))
  ? JSON.parse(readFileSync(join(addon, "manifest.json"), "utf8"))
      .browser_specific_settings.gecko.id
  : "";
const listing = readFileSync(
  new URL("./fixtures/job.html", import.meta.url),
  "utf8",
);
const postingSection = `<section id="job-description"><h2>Qualifications</h2><p>Go and PostgreSQL</p><p>Event-driven architecture</p><p>Kubernetes certification</p></section>`;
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
const results = resolve("test-results");

function startFixture(name, flag) {
  const args = ["test", "-count=1", `-run=^${name}$`, "./backend"];
  const backend =
    process.env.APPLYTALLY_FIXTURE_RUNNER === "docker"
      ? spawn("docker", [
          "run",
          "--rm",
          "-p",
          "127.0.0.1:3211:3210",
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
            APPLYTALLY_FIXTURE_LISTEN: "127.0.0.1:3211",
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
  let text = "";
  for (const stream of [backend.stdout, backend.stderr])
    stream.on("data", (chunk) => (text += chunk));
  return { backend, output: () => text };
}

async function stopFixture(backend) {
  await fetch(`${fixtureApi}/test/shutdown`).catch(() => undefined);
  if (backend.exitCode === null)
    await Promise.race([once(backend, "exit"), wait(15000)]);
  if (backend.exitCode === null) backend.kill();
}

async function eventually(callback, description, attempts = 100) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try {
      return await callback();
    } catch (error) {
      last = error;
      await wait(100);
    }
  }
  throw new Error(description, { cause: last });
}

async function startFixtureAndProxy(t, name, flag) {
  const { backend, output } = startFixture(name, flag);
  t.after(() => stopFixture(backend));
  await eventually(
    async () => {
      assert.equal(backend.exitCode, null, output());
      const health = await fetch(`${fixtureApi}/healthz`);
      assert.equal(health.headers.get("x-applytally-fixture"), "ready");
    },
    "Go fixture did not start.",
    1200,
  );
  const siteDir = resolve("dist/site");
  const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".woff2": "font/woff2",
  };
  const proxy = createServer((req, res) => {
    const path = new URL(req.url, site).pathname;
    if (/^\/(v1|test|healthz)\b/.test(path)) {
      const upstream = request(
        `${fixtureApi}${req.url}`,
        { method: req.method, headers: req.headers },
        (reply) => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
        },
      );
      upstream.on("error", () => res.writeHead(502).end());
      req.pipe(upstream);
      return;
    }
    const file = path.endsWith("/") ? `${path}index.html` : path;
    try {
      const body = readFileSync(join(siteDir, file));
      res.writeHead(200, {
        "Content-Type":
          types[file.slice(file.lastIndexOf("."))] ?? "text/plain",
      });
      res.end(body);
    } catch {
      res.writeHead(404).end("Not found");
    }
  });
  proxy.listen(3210, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => proxy.close());
}

// Firefox's remote debugging protocol, used once to run code in the add-on's
// background page: it opens the panel, which BiDi may not navigate to.
async function rdp(port) {
  const socket = await eventually(
    () =>
      new Promise((resolve, reject) => {
        const s = connect(port, "127.0.0.1", () => resolve(s));
        s.once("error", reject);
      }),
    "Firefox debugger did not accept connections.",
    100,
  );
  let buffer = Buffer.alloc(0);
  const packets = [];
  const waiters = [];
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const colon = buffer.indexOf(":");
      if (colon < 0) break;
      const length = Number(buffer.subarray(0, colon));
      if (buffer.length < colon + 1 + length) break;
      const packet = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length));
      buffer = buffer.subarray(colon + 1 + length);
      if (waiters.length) waiters.shift()(packet);
      else packets.push(packet);
    }
  });
  const next = () =>
    packets.length
      ? Promise.resolve(packets.shift())
      : new Promise((resolve) => waiters.push(resolve));
  const send = (packet) => {
    const body = Buffer.from(JSON.stringify(packet));
    socket.write(`${body.length}:`);
    socket.write(body);
  };
  await next(); // greeting
  return { next, send, close: () => socket.end() };
}

async function inBackground(port, code) {
  const r = await rdp(port);
  try {
    r.send({ to: "root", type: "listAddons" });
    const { addons } = await r.next();
    const descriptor = addons.find((item) => item.id === geckoId);
    assert.ok(descriptor, "the add-on is installed");
    r.send({
      to: descriptor.actor,
      type: "getWatcher",
      isServerTargetSwitchingEnabled: true,
    });
    const watcher = await r.next();
    r.send({ to: watcher.actor, type: "watchTargets", targetType: "frame" });
    let consoleActor;
    for (;;) {
      const packet = await r.next();
      if (
        packet.type === "target-available-form" &&
        packet.target?.url?.endsWith("/_generated_background_page.html")
      )
        consoleActor = packet.target.consoleActor;
      if (!packet.type) break;
    }
    assert.ok(consoleActor, "found the background page");
    r.send({ to: consoleActor, type: "evaluateJSAsync", text: code });
    for (;;) {
      const packet = await r.next();
      if (packet.type === "evaluationResult") {
        assert.equal(packet.hasException, false, JSON.stringify(packet));
        return;
      }
    }
  } finally {
    r.close();
  }
}

async function launch(t) {
  const uuid = randomUUID();
  const port = 6100 + Math.floor(Math.random() * 800);
  const browser = await puppeteer.launch({
    browser: "firefox",
    executablePath: firefoxBin,
    headless: true,
    // Lets BiDi script the add-on's own pages, which Firefox treats as
    // privileged. Test-only.
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
    args: [
      "--no-remote",
      "--new-instance",
      "-start-debugger-server",
      `${port}`,
    ],
    extraPrefsFirefox: {
      "devtools.debugger.remote-enabled": true,
      "devtools.chrome.enabled": true,
      "devtools.debugger.prompt-connection": false,
      // Pin the add-on's internal UUID so its origin is known.
      "extensions.webextensions.uuids": JSON.stringify({ [geckoId]: uuid }),
    },
  });
  t.after(() => browser.close());
  await browser.installExtension(addon);
  const origin = `moz-extension://${uuid}`;

  const openPanel = async () => {
    const before = new Set(await browser.pages());
    await inBackground(port, "chrome.tabs.create({ url: 'panel.html' })");
    const panel = await eventually(async () => {
      for (const page of await browser.pages()) {
        if (before.has(page)) continue;
        const href = await page.evaluate(() => location.href);
        if (href === `${origin}/panel.html`) return page;
      }
      throw new Error("panel tab not found");
    }, "The add-on did not open its panel.");
    const errors = [];
    panel.on("pageerror", (error) => errors.push(error.message));
    return { panel, errors };
  };
  return { browser, origin, openPanel };
}

// BiDi cannot send input to the add-on's privileged pages, only run scripts
// there, so these helpers act through the DOM: buttons are clicked by their
// accessible name and fields are set the way React expects.
async function click(page, name) {
  await eventually(
    async () =>
      assert.ok(
        await page.evaluate((name) => {
          const label = (node) =>
            (node.getAttribute("aria-label") ?? node.textContent)
              .replace(/\s+/g, " ")
              .trim();
          const node = [
            ...document.querySelectorAll("button, [role=button], a"),
          ].find(
            (node) =>
              node.getClientRects().length > 0 &&
              !node.disabled &&
              !node.closest("[inert]") &&
              label(node) === name,
          );
          node?.click();
          return Boolean(node);
        }, name),
      ),
    `No enabled button named "${name}".`,
  );
}
async function fill(page, target, value) {
  await eventually(
    async () =>
      assert.ok(
        await page.evaluate(
          (target, value) => {
            const shown = (node) => node && node.getClientRects().length > 0;
            let control = target.startsWith("#")
              ? document.querySelector(target)
              : [...document.querySelectorAll("label")]
                  .filter(shown)
                  .find(
                    (label) =>
                      label.textContent.replace(/\s+/g, " ").trim() ===
                        target ||
                      label.firstChild?.textContent?.trim() === target,
                  )?.control;
            control ??= [
              ...document.querySelectorAll(`[aria-label="${target}"]`),
            ].find(shown);
            if (!shown(control)) return false;
            const prototype = Object.getPrototypeOf(control);
            Object.getOwnPropertyDescriptor(prototype, "value").set.call(
              control,
              value,
            );
            control.dispatchEvent(new Event("input", { bubbles: true }));
            control.dispatchEvent(new Event("change", { bubbles: true }));
            return true;
          },
          target,
          value,
        ),
      ),
    `No field "${target}".`,
  );
}
async function sees(page, text, timeout = 10000) {
  const pattern =
    text instanceof RegExp
      ? text
      : new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const deadline = Date.now() + timeout;
  let body = "";
  while (Date.now() < deadline) {
    body = await page.evaluate(() => document.body.innerText).catch(() => "");
    if (pattern.test(body)) return;
    await wait(100);
  }
  throw new Error(`Did not see ${pattern} in:\n${body.slice(0, 1500)}`);
}
const statusText = (panel) =>
  panel.$eval("#status", (node) => node.textContent ?? "");

test(
  "Firefox add-on: profile, fit check and approved autofill bound to the page",
  { skip, timeout: 240000 },
  async (t) => {
    await startFixtureAndProxy(
      t,
      "TestBrowserFixture",
      "APPLYTALLY_BROWSER_TEST_SERVER",
    );
    const jobs = createServer((req, res) => {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (req.url === "/embedded") res.end(embedded);
      else if (req.url === "/frame") res.end(framed);
      else res.end(listing);
    });
    jobs.listen(0, "127.0.0.1");
    await once(jobs, "listening");
    t.after(() => jobs.close());
    const jobURL = `http://127.0.0.1:${jobs.address().port}/job`;
    const embeddedURL = `http://127.0.0.1:${jobs.address().port}/embedded`;

    const { browser, openPanel } = await launch(t);
    const page = (await browser.pages())[0];
    await page.goto(jobURL);
    const { panel, errors } = await openPanel();
    const setActive = async () => {
      await page.bringToFront();
      await eventually(async () => {
        const active = await panel.evaluate(
          async () =>
            (
              await chrome.tabs.query({ active: true, lastFocusedWindow: true })
            )[0]?.url,
        );
        assert.equal(active, jobURL);
        // Headless Firefox lays out a tab only after switching to it; a real
        // user opens ApplyTally on the tab already on screen.
        assert.ok(
          await page.evaluate(
            () =>
              document.visibilityState === "visible" &&
              document.querySelector("#given").getBoundingClientRect().width >
                0,
          ),
        );
      }, "Firefox did not select the job tab.");
    };

    await sees(panel, "Build your profile");
    await fill(panel, "Full name", "Zoë Example");
    await fill(
      panel,
      "#profile-view input[type=email]",
      "applicant@example.test",
    );
    await fill(
      panel,
      "LinkedIn profile URL",
      "https://www.linkedin.com/in/example",
    );
    await click(panel, "Add experience");
    await fill(panel, "Title", "Platform Engineer");
    await fill(panel, "Organization", "North & Oak");
    await fill(panel, "Details", "Built Go systems with PostgreSQL.");
    await click(panel, "Add to profile");
    await click(panel, "Save profile");
    await sees(panel, "Check this job");

    await setActive();
    await click(panel, "Check fit");
    await sees(panel, "80/100");
    await click(panel, "Continue to résumé");
    await setActive();
    // The panel scans when it opens; scan again now the tab is laid out.
    await click(panel, "Scan page again");
    await click(panel, "Review autofill");
    await sees(panel, "Approve application autofill");
    await click(panel, "Approve & fill");
    await eventually(
      async () => assert.match(await statusText(panel), /Filled First name/),
      "Autofill did not report success.",
    );
    const value = (selector) => page.$eval(selector, (node) => node.value);
    assert.equal(await value("#given"), "Zoë");
    assert.equal(await value("#email"), "applicant@example.test");
    assert.equal(await value("#password"), "Private form contents");
    assert.equal(
      await page.$eval("body", (body) => body.getAttribute("data-submitted")),
      null,
    );

    // Loading the page again makes a new document, which must refuse a review
    // made on the old one. (A plain reload would restore the filled values in
    // Firefox, and filled fields are never overwritten.)
    await page.goto(jobURL);
    await setActive();
    await click(panel, "Check this tab again");
    await click(panel, "Continue to résumé");
    await click(panel, "Scan page again");
    await click(panel, "Review autofill");
    await sees(panel, "Approve application autofill");
    await page.goto(jobURL);
    await setActive();
    await click(panel, "Approve & fill");
    await eventually(
      async () => assert.match(await statusText(panel), /changed/i),
      "A review survived a page reload.",
    );
    assert.equal(await value("#given"), "");

    // A form inside a same-site frame and a closed shadow root.
    await page.goto(embeddedURL);
    await eventually(async () => {
      await page.bringToFront();
      assert.equal(
        await panel.evaluate(
          async () =>
            (
              await chrome.tabs.query({ active: true, lastFocusedWindow: true })
            )[0]?.url,
        ),
        embeddedURL,
      );
      const frame = page.frames().find((item) => item.url().endsWith("/frame"));
      assert.ok(
        await frame?.evaluate(
          () =>
            window.applicationRoot
              ?.getElementById("given")
              .getBoundingClientRect().width > 0,
        ),
      );
    }, "Firefox did not show the framed form.");
    await click(panel, "Check this tab again");
    await click(panel, "Continue to résumé");
    await click(panel, "Scan page again");
    await sees(
      panel,
      "Application form found inside a frame: First name, Email, résumé upload.",
    );
    await click(panel, "Review autofill");
    await sees(panel, "in a frame on the page");
    await click(panel, "Approve & fill");
    await eventually(
      async () => assert.match(await statusText(panel), /Filled First name/),
      "Autofill in the frame did not report success.",
    );
    const frameDoc = page
      .frames()
      .find((item) => item.url().endsWith("/frame"));
    assert.deepEqual(
      await frameDoc.evaluate(() => [
        window.applicationRoot.getElementById("given").value,
        window.applicationRoot.getElementById("resume").files[0]?.name,
      ]),
      ["Zoë", "ApplyTally-Backend-Engineer-Resume.docx"],
    );
    assert.deepEqual(errors, []);
  },
);

test(
  "Firefox add-on: sign-in, payment tab and website profile through the relay",
  { skip, timeout: 240000 },
  async (t) => {
    await startFixtureAndProxy(
      t,
      "TestHostedBrowserFixture",
      "APPLYTALLY_BROWSER_TEST_HOSTED",
    );
    const { browser, origin, openPanel } = await launch(t);
    const { panel, errors } = await openPanel();
    const email = "applicant@example.test";

    await sees(panel, "Sign in to ApplyTally");
    // Google sign-in returns to this address; docs/publishing.md lists it for
    // the OAuth client's redirect URIs.
    assert.equal(
      await panel.evaluate(() => chrome.identity.getRedirectURL()),
      `https://${createHash("sha1").update(geckoId).digest("hex")}.extensions.allizom.org/`,
    );
    await fill(panel, "#account-content input[type=email]", email);
    await click(panel, "Email me a code");
    await sees(panel, /sent a 6-digit code/);
    const code = await (
      await fetch(`${fixtureApi}/test/code?email=${email}`)
    ).text();
    await fill(panel, "#account-content input[inputmode=numeric]", code);
    await click(panel, "Sign in");
    await sees(panel, `Signed in as ${email}.`);

    // Use up the free allowance through the API, as the add-on would.
    const session = await panel.evaluate(
      async () => (await chrome.storage.local.get("session")).session,
    );
    for (let n = 0; ; n++) {
      const res = await fetch(`${fixtureApi}/v1/applications`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.token}`,
          "Content-Type": "application/json",
          Origin: origin,
        },
        body: JSON.stringify({
          url: `https://jobs.example.test/${n}`,
          title: `Role ${n}`,
          organization: "Example",
          location: "Remote",
          tier: "autofill",
        }),
      });
      if (res.status === 402) break;
      assert.equal(res.status, 200, await res.text());
      assert.ok(n < 100);
    }
    await click(panel, "Account");
    await sees(panel, "30 of 30 free applications used");
    mkdirSync(results, { recursive: true });

    // The payment tab opens on the website and signs in through the relay.
    const opened = new Promise((resolve) =>
      browser.once("targetcreated", (target) => resolve(target.page())),
    );
    await click(panel, "Buy credits or add a card");
    const account = await opened;
    await eventually(
      async () => {
        const href = await account.evaluate(() => location.href);
        assert.equal(href, `${site}/account/`);
        assert.match(
          await account.evaluate(() => document.body.innerText),
          new RegExp(email),
        );
      },
      "The website account page did not sign in.",
      150,
    );
    // Let the page's one reload after the handoff finish.
    await wait(1500);
    await account.waitForFunction(() => document.readyState === "complete");
    const web = await account.evaluate(() =>
      JSON.parse(localStorage.getItem("applytally.session") ?? "null"),
    );
    assert.equal(web?.email, email);
    assert.notEqual(web.token, session.token);
    await account.setViewport({ width: 1100, height: 900 });
    await account.screenshot({
      path: join(results, "firefox-website-account.png"),
      fullPage: true,
    });

    // The website's profile page edits the add-on's profile.
    // A tab of its own: the account tab reloads once after the handoff.
    const profile = await browser.newPage();
    await profile.goto(`${site}/profile/`);
    await sees(profile, /Kept by the ApplyTally extension/, 15000);
    await fill(profile, "Full name", "Applicant Example");
    const csv = join(
      mkdtempSync(join(tmpdir(), "applytally-csv-")),
      "Positions.csv",
    );
    writeFileSync(
      csv,
      "\ufeffCompany Name,Title,Description,Location,Started On,Finished On\r\n" +
        "Example Studio,Accompanist,Rehearsal pianist.,Remote,Mar 2022,\r\n",
    );
    const input = await profile.$("#linkedin-files");
    await input.uploadFile(csv);
    await sees(profile, "Accompanist");
    await click(profile, "Save profile");
    await sees(profile, /Profile saved/, 15000);
    const stored = await panel.evaluate(
      async () => (await chrome.storage.local.get("profile")).profile,
    );
    assert.equal(stored.contact.name, "Applicant Example");
    assert.deepEqual(
      stored.evidence.map((item) => item.title),
      ["Accompanist"],
    );

    // Other pages, forged sessions and replayed handoffs are refused.
    const ask = (message) =>
      new Promise((resolve) => {
        const id = crypto.randomUUID();
        addEventListener("message", (event) => {
          if (
            event.data?.source === "applytally-extension" &&
            event.data.id === id
          )
            resolve(event.data.reply);
        });
        postMessage(
          { source: "applytally-page", id, message },
          location.origin,
        );
      });
    const other = await browser.newPage();
    await other.goto(`${site}/terms/`);
    assert.equal(
      (
        await other.evaluate(ask, {
          type: "profile",
          op: "open",
          token: web.token,
        })
      ).error,
      "Not allowed.",
    );
    assert.match(
      (await other.evaluate(ask, { type: "profile", op: "clear" })).error,
      /lost access/,
    );
    await other.goto(`${site}/profile/`);
    await sees(other, /Kept by the ApplyTally extension|Log in/, 15000);
    assert.match(
      (
        await other.evaluate(ask, {
          type: "profile",
          op: "open",
          token: "v1.forged.token",
        })
      ).error,
      /Log in on this website again/,
    );
    await other.goto(`${site}/terms/`);
    assert.equal(
      await other.evaluate(ask, {
        type: "payment-session",
        nonce: crypto.randomUUID(),
      }),
      null,
    );
    assert.deepEqual(errors, []);
  },
);
