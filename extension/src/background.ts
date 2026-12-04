import { api } from "./api.js";
import { sessionEmail } from "./session.js";

interface PaymentTab {
  nonce: string;
  origin: string;
  email: string;
  expiresAt: number;
}

const tabKey = (id: number) => `paymentTab:${id}`;
const signingIn = new Set<number>();

async function openPayment() {
  const siteUrl = (await api.config()).siteUrl;
  const email = await sessionEmail();
  if (!siteUrl || !email)
    throw new Error("Sign in to ApplyTally before opening payment settings.");
  const url = new URL("/account/", siteUrl);
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(url.hostname)
    )
  )
    throw new Error("The payment website is unavailable.");
  const nonce = crypto.randomUUID();
  url.hash = new URLSearchParams({
    extension: chrome.runtime.id,
    handoff: nonce,
  }).toString();

  const { id } = await chrome.tabs.create({
    url: "about:blank",
    active: false,
  });
  if (id === undefined) throw new Error("Could not open the payment tab.");
  try {
    const pending: PaymentTab = {
      nonce,
      origin: url.origin,
      email,
      expiresAt: Date.now() + 120_000,
    };
    await chrome.storage.session.set({ [tabKey(id)]: pending });
    await chrome.tabs.update(id, { url: url.href, active: true });
  } catch (error) {
    await chrome.storage.session.remove(tabKey(id));
    await chrome.tabs.remove(id).catch(() => undefined);
    throw error;
  }
}

async function signInTab(nonce: string, sender: chrome.runtime.MessageSender) {
  const id = sender.tab?.id;
  if (id === undefined || sender.frameId !== 0 || signingIn.has(id)) return;
  signingIn.add(id);
  try {
    const key = tabKey(id);
    const pending = (
      await chrome.storage.session.get<Record<string, PaymentTab>>(key)
    )[key];
    if (
      !pending ||
      pending.nonce !== nonce ||
      pending.origin !== sender.origin ||
      pending.expiresAt <= Date.now() ||
      pending.email !== (await sessionEmail()) ||
      !sender.url ||
      new URL(sender.url).pathname !== "/account/"
    )
      return;
    await chrome.storage.session.remove(key);
    const session = await api.websiteSession();
    if (session.email === pending.email) return session;
  } finally {
    signingIn.delete(id);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "open-payment" || sender.id !== chrome.runtime.id)
    return;
  void openPayment().then(
    () => respond({ ok: true }),
    (error: unknown) =>
      respond({
        error:
          error instanceof Error
            ? error.message
            : "Could not open the payment page.",
      }),
  );
  return true;
});

chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  if (
    message?.type !== "payment-session" ||
    typeof message.nonce !== "string" ||
    !/^[a-f0-9-]{36}$/.test(message.nonce)
  )
    return;
  void signInTab(message.nonce, sender).then(
    (session) => respond(session ?? null),
    () => respond(null),
  );
  return true;
});

chrome.tabs.onRemoved.addListener((id) => {
  void chrome.storage.session.remove(tabKey(id));
});
