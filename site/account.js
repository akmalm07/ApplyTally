// Account page: balances, payment history, and the two ways to pay. Card
// details are entered in Stripe's Payment Element, embedded in this page;
// they go straight to Stripe and never reach ApplyTally's servers.
import { api, ApiError, clearSession, money, session } from "/session.js";

const root = document.querySelector("[data-account]");
const form = root.querySelector("[data-pay]");
const packsBox = form.querySelector("[data-packs]");
const payButton = form.querySelector("[data-pay-button]");
const payError = form.querySelector("[data-pay-error]");
const payNote = form.querySelector("[data-pay-note]");
const status = root.querySelector("[data-status]");
const $ = (name) => root.querySelector(`[data-${name}]`);

if (!session()) location.replace("/login/?next=/account/");

let config = {};
let account = {};
let stripe;
let elements;
let mode = "credits";
let pack = 1000;
let working = false;

function say(message, error = false) {
  status.textContent = message;
  status.classList.toggle("error", error);
}

function fail(error) {
  if (error instanceof ApiError && error.status === 401) {
    location.replace("/login/?next=/account/");
    return;
  }
  say(error.message, true);
}

const monthName = (month) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

function render(history) {
  account = history.account;
  $("email").textContent = account.email;
  $("free").textContent = `${account.freeRemaining} of ${account.freeLimit}`;
  $("credits").textContent = money(account.creditCents);
  $("month").textContent = `${money(account.monthCents)} of ${money(account.pricing.monthlyCapCents)}`;
  $("card").textContent = account.paymentReady
    ? `${account.cardBrand ? account.cardBrand[0].toUpperCase() + account.cardBrand.slice(1) : "Card"} ···· ${account.cardLast4 || "····"}`
    : "None saved";
  $("past-due").hidden = !account.pastDue;
  $("remove-card").hidden = !account.paymentReady;

  const rows = [
    ...history.purchases.map((purchase) => ({
      at: purchase.created,
      date: new Date(purchase.created * 1000).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
      item: "Prepaid credits",
      cents: purchase.cents,
    })),
    ...history.months
      .filter((usage) => usage.cents > 0)
      .map((usage) => ({
        at: Date.parse(`${usage.month}-28T00:00:00Z`) / 1000,
        date: monthName(usage.month),
        item: usage.invoiced ? "Monthly bill, charged to card" : "Monthly bill, charged at month end",
        cents: usage.cents,
      })),
  ].sort((a, b) => b.at - a.at);
  const body = $("history");
  body.replaceChildren(
    ...rows.map((row) => {
      const line = document.createElement("tr");
      const date = document.createElement("td");
      date.textContent = row.date;
      const item = document.createElement("th");
      item.scope = "row";
      item.textContent = row.item;
      const amount = document.createElement("td");
      amount.className = "num";
      amount.textContent = money(row.cents);
      line.append(date, item, amount);
      return line;
    }),
  );
  $("history-empty").hidden = rows.length > 0;
  updateButton();
}

function renderPacks() {
  const pricing = config.pricing;
  packsBox.replaceChildren(packsBox.querySelector("legend"));
  for (const cents of config.creditPacks) {
    const option = document.createElement("label");
    option.className = "pack";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "pack";
    input.value = String(cents);
    input.checked = cents === pack;
    const amount = document.createElement("strong");
    amount.textContent = money(cents);
    const covers = document.createElement("span");
    covers.textContent = `${Math.floor(cents / pricing.autofillCents)} autofills or ${Math.floor(cents / pricing.tailoredCents)} tailored`;
    option.append(input, amount, covers);
    packsBox.append(option);
  }
}

function updateButton() {
  if (working || !elements) return;
  payButton.disabled = false;
  if (mode === "credits") {
    payButton.textContent = `Pay ${money(pack)}`;
    payNote.textContent = "Payments are processed by Stripe. ApplyTally never sees your card number. Credits do not expire.";
  } else {
    payButton.textContent = account.paymentReady ? "Replace card" : "Save card for monthly billing";
    payNote.textContent =
      "Nothing is charged now. On the 1st of each month you are billed for the previous month's applications, never more than $20.00.";
  }
}

const appearance = {
  theme: "flat",
  variables: {
    colorPrimary: "#2140b8",
    colorBackground: "#fbf9f1",
    colorText: "#1c2a6b",
    colorTextSecondary: "#4d5a93",
    colorDanger: "#c4312a",
    fontFamily: "Barlow, 'Segoe UI', sans-serif",
    fontSizeBase: "16px",
    borderRadius: "0px",
    spacingUnit: "4px",
  },
  rules: {
    ".Input": {
      border: "1px solid #1c2a6b",
      boxShadow: "none",
      color: "#2140b8",
      fontFamily: "'Courier Prime', 'Courier New', monospace",
    },
    ".Input:focus": { outline: "2px solid #2140b8", outlineOffset: "-2px", boxShadow: "none" },
    // A card field with a problem: the same steady red edge as the site's forms.
    ".Input--invalid": { borderColor: "#c4312a", boxShadow: "0 0 0 1px #c4312a", color: "#2140b8" },
    ".Input--invalid:focus": { outline: "2px solid #c4312a", outlineOffset: "-2px", boxShadow: "none" },
    ".Error": { color: "#c4312a", fontWeight: "500" },
    ".Label": {
      fontFamily: "'Barlow Condensed', 'Arial Narrow', sans-serif",
      fontWeight: "500",
      letterSpacing: "0.06em",
      textTransform: "uppercase",
    },
    ".Tab": { border: "1px solid #1c2a6b", boxShadow: "none" },
    ".Tab--selected": { borderColor: "#2140b8", boxShadow: "0 0 0 1px #2140b8" },
  },
};
const fonts = [
  ["Barlow", "barlow-latin-400-normal", "400"],
  ["Barlow Condensed", "barlow-condensed-latin-500-normal", "500"],
  ["Courier Prime", "courier-prime-latin-400-normal", "400"],
].map(([family, file, weight]) => ({ family, weight, src: `url(${location.origin}/fonts/${file}.woff2)` }));

function loadStripe() {
  if (window.Stripe) return Promise.resolve(window.Stripe);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://js.stripe.com/v3/";
    script.onload = () => resolve(window.Stripe);
    script.onerror = () => reject(new Error("Could not load the payment form. Check your connection and reload."));
    document.head.append(script);
  });
}

// The form is mounted before any payment exists; the intent is created on
// submit, so changing the pack or the method never leaves stray payments.
function mount() {
  elements?.getElement("payment")?.destroy();
  // The server's "ApplyTally cards" configuration offers card, Google Pay
  // and Apple Pay; scripts/stripe-setup.mjs is where methods are added.
  const shared = {
    currency: "usd",
    appearance,
    fonts,
    ...(config.stripePaymentMethodConfiguration && {
      paymentMethodConfiguration: config.stripePaymentMethodConfiguration,
    }),
  };
  elements = stripe.elements(
    mode === "credits" ? { mode: "payment", amount: pack, ...shared } : { mode: "setup", ...shared },
  );
  const element = elements.create("payment", {
    layout: "tabs",
    wallets: { googlePay: "auto", applePay: "auto", link: "never" },
  });
  element.on("change", () => (payError.textContent = ""));
  element.mount(form.querySelector("[data-payment-element]"));
  updateButton();
}

async function confirmWithServer(intent) {
  const result = await api("/v1/billing/confirm", { method: "POST", body: { intent } });
  if (result.status === "processing") {
    say(result.message);
    return;
  }
  const before = account.creditCents ?? 0;
  render(result);
  status.scrollIntoView({ behavior: "smooth", block: "center" });
  say(
    intent.startsWith("pi_")
      ? `Added ${money(result.account.creditCents - before)} in credits.`
      : "Card saved. You will be billed monthly for what you use.",
  );
}

form.addEventListener("change", (event) => {
  const input = event.target;
  if (input.name === "mode" && input.value !== mode) {
    mode = input.value;
    packsBox.hidden = mode !== "credits";
    payError.textContent = "";
    mount();
  } else if (input.name === "pack") {
    pack = Number(input.value);
    elements?.update({ amount: pack });
    updateButton();
  }
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (working || !elements) return;
  working = true;
  payButton.disabled = true;
  payButton.textContent = mode === "credits" ? "Paying…" : "Saving card…";
  payError.textContent = "";
  void (async () => {
    try {
      const { error: invalid } = await elements.submit();
      if (invalid) {
        payError.textContent = invalid.message;
        return;
      }
      const started = await api(mode === "credits" ? "/v1/billing/credits" : "/v1/billing/card", {
        method: "POST",
        body: mode === "credits" ? { cents: pack } : {},
      });
      const options = {
        elements,
        clientSecret: started.clientSecret,
        confirmParams: { return_url: `${location.origin}/account/` },
        redirect: "if_required",
      };
      const { error } =
        mode === "credits" ? await stripe.confirmPayment(options) : await stripe.confirmSetup(options);
      if (error) {
        payError.textContent = error.message ?? "The payment did not go through.";
        return;
      }
      await confirmWithServer(started.intent);
      mount();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) fail(error);
      else payError.textContent = error.message;
    } finally {
      working = false;
      updateButton();
    }
  })();
});

$("remove-card").addEventListener("click", () => {
  if (!window.confirm("Remove your saved card? You can still pay with credits.")) return;
  void api("/v1/billing/card/remove", { method: "POST", body: {} })
    .then((history) => {
      render(history);
      say("Card removed.");
    })
    .catch(fail);
});

$("logout").addEventListener("click", () => {
  clearSession();
  location.assign("/");
});

async function start() {
  const [configResult, billing] = await Promise.all([api("/v1/config"), api("/v1/billing")]);
  config = configResult;
  pack = config.creditPacks.includes(1000) ? 1000 : config.creditPacks[0];
  renderPacks();
  render(billing);

  // Returning from a payment method that redirects (some banks' checks).
  const params = new URLSearchParams(location.search);
  const returned = params.get("payment_intent") ?? params.get("setup_intent");
  if (returned) {
    window.history.replaceState(null, "", "/account/");
    await confirmWithServer(returned).catch(fail);
  }

  if (!config.stripePublishableKey) {
    payButton.textContent = "Payments are not set up yet";
    payNote.textContent = "This server has no Stripe key configured.";
    return;
  }
  stripe = (await loadStripe())(config.stripePublishableKey);
  mount();
}

start()
  .catch(fail)
  .finally(() => root.removeAttribute("aria-busy"));
