// Starts Google sign-in. Google returns the visitor to /auth/google/ with a
// signed ID token, which the API checks against the nonce saved here.
import { api } from "/session.js";

const storageKey = "applytally.google";

export function redirectUri() {
  return `${location.origin}/auth/google/`;
}

/** Shows the Google button when the server has a Google client configured. */
export async function setUpGoogle(container, next, beforeStart) {
  let config;
  try {
    config = await api("/v1/config");
  } catch {
    return;
  }
  if (!config.googleClientId) return;
  container.hidden = false;
  container.querySelector("button").addEventListener("click", () => {
    if (beforeStart && !beforeStart()) return;
    const random = () => crypto.randomUUID();
    const attempt = { nonce: random(), state: random(), next: next() };
    sessionStorage.setItem(storageKey, JSON.stringify(attempt));
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: config.googleClientId,
      response_type: "id_token",
      redirect_uri: redirectUri(),
      scope: "openid email",
      nonce: attempt.nonce,
      state: attempt.state,
      prompt: "select_account",
    }).toString();
    location.assign(url.toString());
  });
}

/** Finishes sign-in on /auth/google/. Returns the page to open next. */
export async function finishGoogle(fragment) {
  const attempt = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
  sessionStorage.removeItem(storageKey);
  const params = new URLSearchParams(fragment);
  if (params.get("error"))
    throw new Error(
      params.get("error") === "access_denied"
        ? "Google sign-in was canceled."
        : "Google could not sign you in. Try again.",
    );
  const token = params.get("id_token");
  if (!attempt || !token || params.get("state") !== attempt.state)
    throw new Error("This sign-in link is not valid. Start again from Log in.");
  const result = await api("/v1/auth/google", {
    method: "POST",
    body: { idToken: token, nonce: attempt.nonce },
  });
  return { result, next: attempt.next };
}
