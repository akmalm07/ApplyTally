// The website session is scoped to this origin; provider credentials stay on the API.
import type {
  Account,
  Pricing,
  ServiceConfig,
} from "../../extension/src/contracts.js";

declare const __API_ORIGIN__: string;
const key = "applytally.session";

interface Session {
  token: string;
  email: string;
}

export function session(): Session | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return value &&
      typeof value.token === "string" &&
      typeof value.email === "string"
      ? value
      : null;
  } catch {
    return null;
  }
}

export function saveSession(token: string, email: string) {
  localStorage.setItem(key, JSON.stringify({ token, email }));
}

export function clearSession() {
  localStorage.removeItem(key);
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfter = 0,
  ) {
    super(message);
  }
}

interface SiteConfig extends ServiceConfig {
  /** Extension IDs the profile page may message. */
  extensionIds?: string[];
  creditPacks?: number[];
  stripePublishableKey?: string;
  stripePaymentMethodConfiguration?: string;
}

export interface BillingHistory {
  account: Account;
  purchases: { intentId: string; created: number; cents: number }[];
  months: { month: string; cents: number; invoiced: boolean }[];
}

export type BillingConfig = SiteConfig & {
  creditPacks: number[];
  pricing: Pricing;
};

export function billingConfig(config: SiteConfig): BillingConfig {
  const packs = config.creditPacks;
  const pricing = config.pricing;
  if (
    !Array.isArray(packs) ||
    !packs.length ||
    packs.some((cents) => !Number.isSafeInteger(cents) || cents <= 0) ||
    !pricing ||
    !Number.isFinite(pricing.autofillCents) ||
    pricing.autofillCents <= 0 ||
    !Number.isFinite(pricing.tailoredCents) ||
    pricing.tailoredCents <= 0
  ) {
    throw new Error("Could not load payment options. Reload and try again.");
  }
  return { ...config, creditPacks: packs, pricing };
}

interface Responses {
  "/v1/config": SiteConfig;
  "/v1/auth/email/start": { sent: boolean };
  "/v1/auth/email/verify": { token: string; account: Account };
  "/v1/auth/google": { token: string; account: Account };
  "/v1/billing": BillingHistory;
  "/v1/promo": { account: Account };
  "/v1/billing/credits": { intent: string; clientSecret: string };
  "/v1/billing/card": { intent: string; clientSecret: string };
  "/v1/billing/confirm":
    BillingHistory | { status: "processing"; message: string };
  "/v1/billing/card/remove": BillingHistory;
  "/v1/billing/priority": BillingHistory;
}

/** Calls the API; a 401 clears the session so the page can ask to log in. */
export async function api<Path extends keyof Responses>(
  path: Path,
  {
    method = "GET",
    body,
  }: { method?: "GET" | "POST"; body?: Record<string, unknown> } = {},
): Promise<Responses[Path]> {
  const current = session();
  const local = ["127.0.0.1", "localhost"].includes(location.hostname);
  const apiBase = local ? "http://127.0.0.1:3210" : __API_ORIGIN__;
  let response;
  try {
    response = await fetch(apiBase + path, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(current ? { Authorization: `Bearer ${current.token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      "Could not reach ApplyTally. Check your connection and try again.",
      0,
    );
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && current) clearSession();
  if (!response.ok)
    throw new ApiError(
      typeof data?.error === "string"
        ? data.error
        : "Something went wrong. Try again.",
      response.status,
      Number.isInteger(data?.retryAfter) ? data.retryAfter : 0,
    );
  return data;
}

export function money(cents: number): string {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

export function nextPage(target: unknown): string {
  return typeof target === "string" && /^\/(?!\/)[\w\-/]*$/.test(target)
    ? target
    : "/account/";
}
