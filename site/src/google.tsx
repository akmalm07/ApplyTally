import { useEffect, useState } from "react";
import { api, nextPage, saveSession } from "./session.js";

const storageKey = "applytally.google";

export function startGoogle(clientId: string, next: string) {
  const attempt = {
    nonce: crypto.randomUUID(),
    state: crypto.randomUUID(),
    next,
  };
  sessionStorage.setItem(storageKey, JSON.stringify(attempt));
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: "id_token",
    redirect_uri: `${location.origin}/auth/google/`,
    scope: "openid email",
    nonce: attempt.nonce,
    state: attempt.state,
    prompt: "select_account",
  }).toString();
  location.assign(url.toString());
}

async function finishGoogle(fragment: string) {
  const stored = sessionStorage.getItem(storageKey);
  sessionStorage.removeItem(storageKey);
  const attempt = JSON.parse(stored ?? "null");
  const params = new URLSearchParams(fragment);
  if (params.get("error"))
    throw new Error(
      params.get("error") === "access_denied"
        ? "Google sign-in was canceled."
        : "Google could not sign you in. Try again.",
    );
  const token = params.get("id_token");
  if (
    !token ||
    !attempt ||
    typeof attempt.nonce !== "string" ||
    typeof attempt.state !== "string" ||
    params.get("state") !== attempt.state
  )
    throw new Error("This sign-in link is not valid. Start again from Log in.");
  const result = await api("/v1/auth/google", {
    method: "POST",
    body: { idToken: token, nonce: attempt.nonce },
  });
  saveSession(result.token, result.account.email);
  return nextPage(attempt.next);
}

export function GoogleCallback() {
  const [status, setStatus] = useState({
    message: "Checking your Google account…",
    error: false,
  });

  useEffect(() => {
    const fragment = location.hash.slice(1);
    // Keep the ID token out of history and out of any later page's referrer.
    window.history.replaceState(null, "", location.pathname);
    void finishGoogle(fragment)
      .then((next) => {
        setStatus({ message: "Signed in.", error: false });
        location.replace(next);
      })
      .catch((error: unknown) => {
        setStatus({
          message:
            error instanceof Error
              ? error.message
              : "Google could not sign you in. Try again.",
          error: true,
        });
      });
  }, []);

  return (
    <section className="doc auth">
      <h1>Signing in</h1>
      <p
        className={status.error ? "status error" : "status"}
        data-status=""
        role="status"
        aria-live="polite"
      >
        {status.message}
      </p>
      <p className="fine" data-retry="" hidden={!status.error}>
        <a href="/login/">Back to Log in</a>
      </p>
    </section>
  );
}
