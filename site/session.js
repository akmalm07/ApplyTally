// The website's sign-in session and API calls. The session token lives in
// localStorage on this origin only; the strict Content-Security-Policy keeps
// third-party script (other than Stripe.js on the account page) off the site.
import { apiBase } from "/config.js";

const key = "applytally.session";

export function session() {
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

export function saveSession(token, email) {
  localStorage.setItem(key, JSON.stringify({ token, email }));
}

export function clearSession() {
  localStorage.removeItem(key);
}

export class ApiError extends Error {
  constructor(message, status, code, retryAfter = 0) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** Calls the API; a 401 clears the session so the page can ask to log in. */
export async function api(path, { method = "GET", body } = {}) {
  const current = session();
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
      typeof data.error === "string"
        ? data.error
        : "Something went wrong. Try again.",
      response.status,
      data.code,
      Number.isInteger(data.retryAfter) ? data.retryAfter : 0,
    );
  return data;
}

export const money = (cents) =>
  (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
