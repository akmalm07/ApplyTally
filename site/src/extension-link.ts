// Talks to the ApplyTally extension from the website. Chrome delivers page
// messages through externally_connectable, addressed by extension ID. Firefox
// has no such API; there the extension's content script marks the page and
// relays window messages, so no extension ID is needed.

const pageSource = "applytally-page";
const extensionSource = "applytally-extension";
// Profile imports call the AI service, which can take a while.
const relayTimeout = 120_000;

export function firefoxBridge(): boolean {
  return document.documentElement.dataset.applytallyBridge === "1";
}

export function chromeMessaging(): boolean {
  return typeof chrome !== "undefined" && !!chrome.runtime?.sendMessage;
}

function relay(message: object): Promise<unknown> {
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const done = (reply: unknown) => {
      clearTimeout(timer);
      window.removeEventListener("message", listen);
      resolve(reply);
    };
    const timer = setTimeout(() => done(undefined), relayTimeout);
    function listen(event: MessageEvent) {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data as {
        source?: unknown;
        id?: unknown;
        reply?: unknown;
      } | null;
      if (data?.source === extensionSource && data.id === id)
        done(data.reply ?? undefined);
    }
    window.addEventListener("message", listen);
    window.postMessage({ source: pageSource, id, message }, location.origin);
  });
}

/** Sends a message to the extension; resolves undefined when none answers. */
export function sendToExtension(
  extension: string | undefined,
  message: object,
): Promise<unknown> {
  if (firefoxBridge()) return relay(message);
  if (extension && chromeMessaging())
    return chrome.runtime
      .sendMessage(extension, message)
      .catch(() => undefined);
  return Promise.resolve(undefined);
}
