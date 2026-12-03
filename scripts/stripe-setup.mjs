// Creates ApplyTally's Stripe catalog. Safe to run again: existing prices are
// found by lookup key and reused.
//
//   ApplyTally credits         one-time prices: $5, $10, $20
//                              (lookup keys applytally_credits_500/1000/2000)
//   ApplyTally monthly usage   1¢ unit price, for monthly invoice lines
//                              (lookup key applytally_usage_cent)
//   Payment method domain      applytally.app (or --domain=...), which Google
//                              Pay and Apple Pay need before they appear
//   "ApplyTally cards"         payment method configuration: card, Google Pay
//                              and Apple Pay on, every other method off
//
// Usage: node scripts/stripe-setup.mjs          (reads STRIPE_SECRET_KEY from the
//        environment or .env; test-mode keys only unless --live is passed)
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
let key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  try {
    const line = readFileSync(resolve(root, ".env"), "utf8")
      .split(/\r?\n/)
      .find((entry) => entry.startsWith("STRIPE_SECRET_KEY="));
    key = line
      ?.slice("STRIPE_SECRET_KEY=".length)
      .trim()
      .replace(/^["']|["']$/g, "");
  } catch {
    // No .env file.
  }
}
if (!key) throw new Error("Set STRIPE_SECRET_KEY or add it to .env.");
const live = !/^(sk|rk)_test_/.test(key);
if (live && !process.argv.includes("--live"))
  throw new Error(
    "This is not a test-mode key. Pass --live to set up the live account.",
  );

async function stripe(method, path, params) {
  const response = await fetch(`https://api.stripe.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(params
        ? { "Content-Type": "application/x-www-form-urlencoded" }
        : {}),
    },
    body: params ? new URLSearchParams(params) : undefined,
  });
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      `${method} ${path}: ${data.error?.message ?? response.status}`,
    );
  return data;
}

async function priceByLookupKey(lookupKey) {
  const found = await stripe(
    "GET",
    `/v1/prices?active=true&lookup_keys[]=${encodeURIComponent(lookupKey)}`,
  );
  return found.data[0];
}

// Products are found through an existing price first, because product search
// can lag behind newly created products by up to a minute.
async function product(name, kind, description, knownLookupKey) {
  const known = await priceByLookupKey(knownLookupKey);
  if (known) return stripe("GET", `/v1/products/${known.product}`);
  const found = await stripe(
    "GET",
    `/v1/products/search?query=${encodeURIComponent(`active:'true' AND metadata['applytally']:'${kind}'`)}`,
  );
  if (found.data[0]) return found.data[0];
  return stripe("POST", "/v1/products", {
    name,
    description,
    "metadata[applytally]": kind,
  });
}

async function price(productId, lookupKey, cents, nickname) {
  const existing = await priceByLookupKey(lookupKey);
  if (existing) return { price: existing, created: false };
  const created = await stripe("POST", "/v1/prices", {
    product: productId,
    currency: "usd",
    unit_amount: String(cents),
    lookup_key: lookupKey,
    nickname,
    "metadata[applytally]": lookupKey,
  });
  return { price: created, created: true };
}

const credits = await product(
  "ApplyTally credits",
  "credits",
  "Prepaid credits for ApplyTally job applications. Spent before any card charge; they do not expire.",
  "applytally_credits_500",
);
const usage = await product(
  "ApplyTally monthly usage",
  "usage",
  "Job applications billed to a saved card for one calendar month, capped at $20.00.",
  "applytally_usage_cent",
);
const results = [
  ...(await Promise.all(
    [500, 1000, 2000].map((cents) =>
      price(
        credits.id,
        `applytally_credits_${cents}`,
        cents,
        `$${cents / 100} credit pack`,
      ),
    ),
  )),
  await price(usage.id, "applytally_usage_cent", 1, "Usage, per cent"),
];
const domainName =
  process.argv.find((arg) => arg.startsWith("--domain="))?.slice(9) ??
  "applytally.app";
const domains = await stripe(
  "GET",
  `/v1/payment_method_domains?domain_name=${encodeURIComponent(domainName)}`,
);
const domain =
  domains.data[0] ??
  (await stripe("POST", "/v1/payment_method_domains", {
    domain_name: domainName,
  }));
// Which methods the payment form offers. Add a method here to offer it.
const allowedMethods = ["card", "google_pay", "apple_pay"];
const configurations = await stripe(
  "GET",
  "/v1/payment_method_configurations?limit=100",
);
let methods =
  configurations.data.find(
    (item) => item.name === "ApplyTally cards" && item.active,
  ) ??
  (await stripe("POST", "/v1/payment_method_configurations", {
    name: "ApplyTally cards",
  }));
const changes = {};
for (const [name, value] of Object.entries(methods)) {
  if (!value?.display_preference) continue;
  const wanted = allowedMethods.includes(name) ? "on" : "off";
  if (value.display_preference.preference !== wanted)
    changes[`${name}[display_preference][preference]`] = wanted;
}
if (Object.keys(changes).length)
  methods = await stripe(
    "POST",
    `/v1/payment_method_configurations/${methods.id}`,
    changes,
  );
const offered = Object.entries(methods)
  .filter(([, value]) => value?.display_preference?.value === "on")
  .map(([name]) => name);

console.log(`Stripe ${live ? "LIVE" : "test"} mode`);
console.log(
  `  Payment methods "${methods.name}" ${methods.id}: ${offered.join(", ")}`,
);
console.log(
  `  Payment method domain ${domain.domain_name}: Google Pay ${domain.google_pay?.status ?? "unknown"}, Apple Pay ${domain.apple_pay?.status ?? "unknown"}`,
);
console.log(`  ${credits.name}: ${credits.id}`);
console.log(`  ${usage.name}: ${usage.id}`);
for (const { price: item, created } of results)
  console.log(
    `  ${item.lookup_key}: ${item.id} ($${(item.unit_amount / 100).toFixed(2)}) ${created ? "created" : "already existed"}`,
  );
