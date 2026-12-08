// Firefox only. Firefox has no externally_connectable, so this content script,
// injected into the ApplyTally website's top frame, relays the website's
// messages to the extension and posts back the reply. The background checks
// the tab, origin and path exactly as it does for Chrome's external messages.
const pageSource = "applytally-page";
const extensionSource = "applytally-extension";

document.documentElement.dataset.applytallyBridge = "1";

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data as {
    source?: unknown;
    id?: unknown;
    message?: unknown;
  } | null;
  if (
    data?.source !== pageSource ||
    typeof data.id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(data.id)
  )
    return;
  const id = data.id;
  void chrome.runtime
    .sendMessage({ type: "page-relay", message: data.message })
    .catch(() => undefined)
    .then((reply: unknown) => {
      window.postMessage(
        { source: extensionSource, id, reply: reply ?? null },
        location.origin,
      );
    });
});
