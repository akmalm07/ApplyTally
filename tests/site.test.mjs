import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright";

const site = resolve("dist/site");
const api = "http://127.0.0.1:3210";
const types = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const firebase = JSON.parse(
  await readFile(new URL("../firebase.json", import.meta.url), "utf8"),
);
const csp = firebase.hosting.headers[0].headers.find(
  ({ key }) => key === "Content-Security-Policy",
).value;

async function serveSite(t) {
  const server = createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const file = resolve(
      site,
      "." + pathname + (pathname.endsWith("/") ? "index.html" : ""),
    );
    res.setHeader(
      "Content-Security-Policy",
      csp.replace("__API_ORIGIN__", api),
    );
    try {
      if (!file.startsWith(site + sep)) throw new Error("Invalid path");
      const content = await readFile(file);
      res.setHeader(
        "Content-Type",
        types[extname(file)] ?? "application/octet-stream",
      );
      res.end(content);
    } catch {
      res.writeHead(404, { "Content-Type": types[".html"] });
      res.end(await readFile(resolve(site, "404.html")));
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

async function shown(locator) {
  await locator.waitFor({ state: "visible", timeout: 5000 });
}

test("website produces standalone HTML for every page", async (t) => {
  const origin = await serveSite(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  for (const [path, heading] of [
    ["/", "Every box filled is one you approved."],
    ["/install/", "Add ApplyTally to Chrome"],
    ["/privacy/", "What ApplyTally keeps, and where"],
    ["/register/", "Open an account"],
    ["/login/", "Log in"],
    ["/account/", "Account"],
    ["/auth/google/", "Signing in"],
    ["/missing/", "This page isn’t on file."],
  ]) {
    const response = await page.goto(origin + path);
    assert.equal(response.status(), path === "/missing/" ? 404 : 200);
    await shown(page.getByRole("heading", { name: heading, exact: true }));
  }
});

test(
  "website demo, login, Google callback, and billing hydrate under the Hosting CSP",
  { timeout: 45000 },
  async (t) => {
    const origin = await serveSite(t);
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        /Content Security Policy|Minified React error/.test(message.text())
      )
        pageErrors.push(message.text());
    });
    const email = "applicant@fixture.test";
    const pricing = {
      freeApplications: 30,
      monthlyCapCents: 2000,
      autofillCents: 5,
      tailoredCents: 15,
    };
    const account = {
      email,
      freeLimit: 30,
      freeRemaining: 30,
      freeResetsAt: Date.parse("2026-12-15T17:00:00Z") / 1000,
      monthCents: 0,
      creditCents: 0,
      paymentReady: false,
      pricing,
    };
    const history = { account, purchases: [], months: [] };
    const signedIn = { token: "synthetic-session", account };
    const config = {
      auth: true,
      billing: true,
      pricing,
      creditPacks: [500, 1000, 2000],
      stripePublishableKey: "pk_test_fixture",
      googleClientId: "fixture-google-client",
    };
    let sends = 0;
    let pack;
    let nonce;
    await context.route(api + "/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const headers = {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "authorization,content-type",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      };
      const respond = (json, status = 200) =>
        route.fulfill({ status, headers, json });
      if (request.method() === "OPTIONS")
        return route.fulfill({ status: 204, headers });
      switch (path) {
        case "/v1/config":
          return respond(config);
        case "/v1/auth/email/start":
          assert.equal(request.postDataJSON().email, email);
          await wait(150);
          sends++;
          return sends === 1
            ? respond({ sent: true })
            : respond({ error: "Wait to resend", retryAfter: 18 }, 429);
        case "/v1/auth/email/verify":
          return request.postDataJSON().code === "123456"
            ? respond(signedIn)
            : respond({ error: "That code is incorrect." }, 401);
        case "/v1/auth/google":
          assert.deepEqual(request.postDataJSON(), {
            idToken: "synthetic-id-token",
            nonce,
          });
          return respond(signedIn);
        case "/v1/billing":
          assert.equal(
            request.headers().authorization,
            "Bearer synthetic-session",
          );
          return respond(history);
        case "/v1/promo":
          if (request.postDataJSON().code !== "EARLY")
            return respond({ error: "That promo code is not valid." }, 400);
          Object.assign(account, { promo: "EARLY", unlimitedAccess: true });
          return respond({ account });
        case "/v1/billing/credits":
          pack = request.postDataJSON().cents;
          return respond({
            intent: "pi_fixture01",
            clientSecret: "synthetic-secret",
          });
        case "/v1/billing/card":
          return respond({
            intent: "seti_fixture01",
            clientSecret: "synthetic-secret",
          });
        case "/v1/billing/confirm":
          if (request.postDataJSON().intent === "pi_fixture01") {
            account.creditCents += pack;
            history.purchases.push({
              intentId: "pi_fixture01",
              created: 1780000000,
              cents: pack,
            });
          } else {
            Object.assign(account, {
              paymentReady: true,
              cardBrand: "visa",
              cardLast4: "4242",
            });
          }
          return respond(history);
        case "/v1/billing/card/remove":
          account.paymentReady = false;
          return respond(history);
        default:
          return route.fulfill({ status: 404, headers });
      }
    });
    await context.route("https://js.stripe.com/v3/", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: `window.Stripe = () => ({
      elements(options) {
        let slot;
        return {
          create: () => ({
            on() {},
            mount(node) { slot = node; slot.textContent = 'Synthetic ' + options.mode + ' form'; },
            destroy() { slot.textContent = ''; },
          }),
          update(options) { if (options.amount === 500) slot.dataset.updated = 'true'; },
          submit: async () => ({}),
        };
      },
      confirmPayment: async () => ({}),
      confirmSetup: async () => ({}),
    });`,
      }),
    );
    await context.route(
      "https://accounts.google.com/o/oauth2/v2/auth?**",
      (route) => {
        const params = new URL(route.request().url()).searchParams;
        nonce = params.get("nonce");
        assert.ok(nonce);
        assert.equal(params.get("client_id"), config.googleClientId);
        assert.equal(params.get("redirect_uri"), origin + "/auth/google/");
        return route.fulfill({
          status: 302,
          headers: {
            location: `${origin}/auth/google/#id_token=synthetic-id-token&state=${params.get("state")}`,
          },
        });
      },
    );

    await page.goto(origin);
    await page.getByRole("button", { name: "Approve & fill" }).click();
    await shown(page.getByText("Approved by applicant"));
    assert.equal(await page.locator(".entry.inked").count(), 6);
    assert.equal(await page.locator(".entry.blank").count(), 1);
    await page
      .getByRole("spinbutton", { name: "Applications this month" })
      .fill("10");
    await shown(
      page.getByText(
        "Tailored résumés cannot be more than the applications this month.",
      ),
    );
    assert.equal(
      await page.locator('[name="tailored"]').getAttribute("aria-invalid"),
      "true",
    );
    await page
      .getByRole("spinbutton", { name: "Applications this month" })
      .fill("999");
    await shown(page.locator("[data-due]").getByText("$20.00"));

    await page.goto(origin + "/register/");
    await page.getByRole("button", { name: "Sign up with Google" }).click();
    await shown(page.getByText("Tick the data notice box first"));
    await page.getByRole("button", { name: "Email me a code" }).click();
    await shown(page.getByText("Enter your email address."));
    await page.getByRole("textbox", { name: /Email address/ }).fill(email);
    await page.getByRole("button", { name: "Email me a code" }).click();
    await shown(
      page.getByText("Tick this box to confirm you have read the data notice."),
    );
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Email me a code" }).click();
    // A second submit while the request is in flight stays local.
    await page.locator("[data-email-form]").evaluate((form) => {
      form.dispatchEvent(
        new Event("submit", { cancelable: true, bubbles: true }),
      );
    });
    await shown(page.getByText("Code sent. It expires in 10 minutes."));
    assert.equal(sends, 1);
    assert.equal(
      await page
        .getByRole("button", { name: /Send a new code in/ })
        .isDisabled(),
      true,
    );
    await page.getByRole("button", { name: "Use a different email" }).click();
    await page.getByRole("button", { name: "Email me a code" }).click();
    await shown(page.getByText("A code was sent to this address moments ago."));
    await page.getByRole("textbox", { name: /6-digit code/ }).fill("000000");
    await page.getByRole("button", { name: "Open my account" }).click();
    await shown(page.getByText("That code is incorrect."));
    await page.getByRole("textbox", { name: /6-digit code/ }).fill("123456");
    await page.getByRole("button", { name: "Open my account" }).click();
    await shown(page.getByText("30 of 30"));
    await shown(page.getByText(/Monthly allowance renews Dec 15, 2026/));
    await shown(
      page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Account" }),
    );

    await page.locator('[name="pack"][value="500"]').check();
    await shown(page.locator("[data-payment-element][data-updated]"));
    await page.getByRole("button", { name: "Pay $5.00" }).click();
    // A receipt confirms the payment; closing it returns to the account.
    const paid = page.getByRole("dialog", { name: "Payment received" });
    await shown(paid.getByText("$5.00 in credits is on your account"));
    await paid.getByRole("button", { name: "Back to account" }).click();
    await page.locator("dialog.receipt").waitFor({ state: "detached" });
    await shown(page.getByText("Added $5.00 in credits."));
    assert.equal(pack, 500);
    await shown(page.getByRole("row", { name: /Prepaid credits.*\$5.00/ }));
    await page.getByRole("radio", { name: /Monthly bill/ }).check();
    await shown(page.getByText("Synthetic setup form"));
    await page
      .getByRole("button", { name: "Save card for monthly billing" })
      .click();
    const saved = page.getByRole("dialog", { name: "Card saved" });
    await shown(saved.getByText("Visa ···· 4242"));
    await page.keyboard.press("Escape");
    await page.locator("dialog.receipt").waitFor({ state: "detached" });
    await shown(page.locator("[data-card]").getByText("Visa ···· 4242"));
    // With credits and a card, the account chooses which pays first.
    const payFirst = page.getByRole("group", { name: "Pay first with" });
    await shown(payFirst);
    assert.equal(
      await payFirst.getByRole("radio", { name: /Credits/ }).isChecked(),
      true,
    );
    await page.getByRole("button", { name: "Log out" }).click();
    await shown(
      page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name: "Log in" }),
    );

    await page.goto(origin + "/auth/google/#error=access_denied");
    await shown(page.getByText("Google sign-in was canceled."));
    assert.equal(new URL(page.url()).hash, "");
    await page.getByRole("link", { name: "Back to Log in" }).click();
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await shown(page.getByText("30 of 30"));
    const promo = page.getByRole("textbox", { name: "Enter promo code" });
    await promo.fill("INVALID");
    await page.getByRole("button", { name: "Apply code" }).click();
    await shown(page.getByText("That promo code is not valid."));
    await promo.fill("EARLY");
    await page.getByRole("button", { name: "Apply code" }).click();
    await shown(page.getByText("Unlimited free access is active."));
    assert.equal(await page.locator("[data-credits]").innerText(), "$5.00");
    assert.equal(await page.locator("[data-pay]").count(), 0);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Remove card" }).click();
    await shown(page.getByText("Card removed."));
    await page.reload();
    await shown(page.getByText("Unlimited free access is active."));
    await page.getByRole("button", { name: "Log out" }).click();
    await page.waitForURL(origin + "/");
    const handoff = "12345678-1234-4abc-8def-123456789012";
    await context.addInitScript(
      ({ handoff }) => {
        window.chrome ??= {};
        window.chrome.runtime = {
          async sendMessage(extension, message) {
            if (
              extension !== "a".repeat(32) ||
              message.type !== "payment-session" ||
              message.nonce !== handoff
            ) {
              return null;
            }
            return {
              token: "synthetic-session",
              email: "applicant@fixture.test",
            };
          },
        };
      },
      { handoff },
    );
    await page.goto(
      origin + "/account/#extension=" + "a".repeat(32) + "&handoff=" + handoff,
    );
    await shown(page.getByText("Unlimited free access is active."));
    assert.equal(page.url(), origin + "/account/");
    assert.deepEqual(pageErrors, []);
  },
);
