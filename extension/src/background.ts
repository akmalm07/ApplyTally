import { api } from "./api.js";
import { apiBase, browser } from "./config.js";
import type { Profile, ProfileDraft } from "./contracts.js";
import {
  cleanContact,
  cleanEligibility,
  cleanEvidence,
  cleanWriting,
  githubHandle,
} from "./profile-rules.js";
import { listResumes, saveProfile, storeProfile } from "./profile-store.js";
import { removeResumeVersion, saveImportedResume } from "./resume-library.js";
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

chrome.tabs.onRemoved.addListener((id) => {
  void chrome.storage.session.remove(tabKey(id));
});

// The website's /profile/ page edits the profile kept here. The page is
// answered only from the ApplyTally site, in its top frame, after it proves
// with its own session that it is signed in to the same account as the
// extension. That tab then stays authorized for 30 minutes of activity.
interface ProfileTab {
  origin: string;
  email: string;
  expiresAt: number;
}
const profileTabKey = (id: number) => `profileTab:${id}`;
const profileTabLifetime = 30 * 60_000;

type ProfileRequest = { type: "profile"; op: string } & Record<string, unknown>;

async function siteOrigin(): Promise<string> {
  const siteUrl = (await api.config()).siteUrl;
  if (!siteUrl) throw new Error("The ApplyTally website is not configured.");
  return new URL(siteUrl).origin;
}

function fromProfilePage(sender: chrome.runtime.MessageSender, origin: string) {
  return (
    sender.tab?.id !== undefined &&
    sender.frameId === 0 &&
    sender.origin === origin &&
    !!sender.url &&
    new URL(sender.url).pathname === "/profile/"
  );
}

async function websiteEmail(token: unknown): Promise<string | undefined> {
  if (typeof token !== "string" || token.length > 2000) return undefined;
  const response = await fetch(`${apiBase}/v1/account`, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: "omit",
  }).catch(() => undefined);
  if (!response?.ok) return undefined;
  const body = (await response.json().catch(() => ({}))) as {
    account?: { email?: unknown };
  };
  return typeof body.account?.email === "string"
    ? body.account.email
    : undefined;
}

async function openProfile(
  message: ProfileRequest,
  sender: chrome.runtime.MessageSender,
) {
  const origin = await siteOrigin();
  if (!fromProfilePage(sender, origin)) return { error: "Not allowed." };
  const extensionEmail = await sessionEmail();
  if (!extensionEmail)
    return {
      error:
        "Sign in to the ApplyTally extension with this account, then reload this page.",
      code: "extension-signed-out",
    };
  const email = await websiteEmail(message.token);
  if (!email) return { error: "Log in on this website again.", code: "login" };
  if (email.toLowerCase() !== extensionEmail.toLowerCase())
    return {
      error: `The extension is signed in as ${extensionEmail}. Sign in to both with the same account to edit your profile here.`,
      code: "different-account",
    };
  const tab: ProfileTab = {
    origin,
    email,
    expiresAt: Date.now() + profileTabLifetime,
  };
  await chrome.storage.session.set({ [profileTabKey(sender.tab!.id!)]: tab });
  const [{ profile }, { profileDraft }] = await Promise.all([
    chrome.storage.local.get<{ profile?: Profile }>("profile"),
    chrome.storage.session.get<{ profileDraft?: ProfileDraft }>("profileDraft"),
  ]);
  // The search index stays here; the page only needs the entries.
  return {
    ok: true,
    email,
    profile: profile && {
      contact: profile.contact,
      evidence: profile.evidence,
      eligibility: profile.eligibility,
      writing: profile.writing && { sample: profile.writing.sample },
    },
    draft: profileDraft,
  };
}

async function authorizedProfileTab(sender: chrome.runtime.MessageSender) {
  const id = sender.tab?.id;
  if (id === undefined || sender.frameId !== 0) return false;
  const key = profileTabKey(id);
  const tab = (
    await chrome.storage.session.get<Record<string, ProfileTab>>(key)
  )[key];
  const email = await sessionEmail();
  if (
    !tab ||
    tab.expiresAt <= Date.now() ||
    tab.origin !== sender.origin ||
    !sender.url ||
    new URL(sender.url).pathname !== "/profile/" ||
    !email ||
    email.toLowerCase() !== tab.email.toLowerCase()
  ) {
    await chrome.storage.session.remove(key);
    return false;
  }
  tab.expiresAt = Date.now() + profileTabLifetime;
  await chrome.storage.session.set({ [key]: tab });
  return true;
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max)
    throw new Error("That request is not valid.");
  return value;
}

async function runProfile(message: ProfileRequest) {
  switch (message.op) {
    case "github":
      return api.github(githubHandle(text(message.handle, 200)));
    case "linkedin":
      return api.linkedin({
        name: text(message.name, 200),
        contents: text(message.contents, 240000),
      });
    case "resume": {
      const input = (message.input ?? {}) as Record<string, unknown>;
      return api.resumeSuggestions(
        typeof input.document === "string"
          ? { document: text(input.document, 1_420_000) }
          : { text: text(input.text, 28000) },
      );
    }
    case "resume-save": {
      const original = (message.original ?? {}) as Record<string, unknown>;
      if (
        original.format !== "text" &&
        original.format !== "docx" &&
        original.format !== "pdf"
      )
        throw new Error("That résumé is not valid.");
      await saveImportedResume(
        text(message.name, 80),
        cleanEvidence(message.evidence),
        {
          name: text(original.name, 200),
          data: text(original.data, 1_420_000),
          format: original.format,
        },
      );
      return null;
    }
    case "save": {
      const contact = cleanContact(
        (message.contact ?? {}) as Record<string, unknown>,
      );
      const evidence = cleanEvidence(message.evidence);
      const saved = (
        await chrome.storage.local.get<{ profile?: Profile }>("profile")
      ).profile;
      // An older website page sends no answers or sample; keep the saved ones.
      const eligibility =
        message.eligibility === undefined
          ? saved?.eligibility
          : cleanEligibility(message.eligibility);
      const writing =
        message.writing === undefined
          ? saved?.writing
          : cleanWriting(message.writing);
      await saveProfile(contact, evidence, eligibility, writing);
      return null;
    }
    case "resumes":
      return listResumes();
    case "resume-remove":
      await removeResumeVersion(text(message.id, 100));
      return null;
    case "clear":
      await storeProfile(undefined);
      return null;
    case "draft": {
      // Unsaved edits may be incomplete, so only their size is checked.
      const draft = (message.draft ?? {}) as Record<string, unknown>;
      const contact = (draft.contact ?? {}) as Record<string, unknown>;
      const profileDraft: ProfileDraft = {
        contact: {
          name: text(contact.name ?? "", 120),
          email: text(contact.email ?? "", 200),
          phone: text(contact.phone ?? "", 55),
          location: text(contact.location ?? "", 100),
          github: text(contact.github ?? "", 500),
          linkedin: text(contact.linkedin ?? "", 500),
          website: text(contact.website ?? "", 500),
        },
        evidence: cleanEvidence(draft.evidence, true),
        eligibility: cleanEligibility(draft.eligibility),
        // A sample being written may be short; only its size is checked.
        writing: {
          sample: text(
            (draft.writing as { sample?: unknown } | undefined)?.sample ?? "",
            45000,
          ),
        },
      };
      await chrome.storage.session.set({ profileDraft });
      return null;
    }
    default:
      throw new Error("That request is not valid.");
  }
}

async function profileRequest(
  request: ProfileRequest,
  sender: chrome.runtime.MessageSender,
) {
  try {
    if (request.op === "open") return await openProfile(request, sender);
    if (!(await authorizedProfileTab(sender)))
      return {
        error: "This page lost access to your profile. Reload it to continue.",
        code: "reopen",
      };
    return { ok: true, value: await runProfile(request) };
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : "ApplyTally could not complete the request.",
    };
  }
}

// Answers the ApplyTally website: the payment tab's sign-in and the profile
// page. Every handler checks the sending tab, frame, origin and path itself.
function fromWebsite(
  message: unknown,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> | undefined {
  const request = message as Record<string, unknown> | null;
  if (
    request?.type === "payment-session" &&
    typeof request.nonce === "string" &&
    /^[a-f0-9-]{36}$/.test(request.nonce)
  )
    return signInTab(request.nonce, sender).then(
      (session) => session ?? null,
      () => null,
    );
  if (request?.type === "profile" && typeof request.op === "string")
    return profileRequest(request as ProfileRequest, sender);
}

// Chrome delivers the website's messages through externally_connectable.
chrome.runtime.onMessageExternal?.addListener((message, sender, respond) => {
  const reply = fromWebsite(message, sender);
  if (!reply) return;
  void reply.then(respond);
  return true;
});

// Firefox has no externally_connectable, so the page-bridge content script
// relays them. The sender is that script in the website's tab; its origin is
// taken from the tab's URL, which the page cannot forge.
if (browser === "firefox") {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (
      message?.type !== "page-relay" ||
      sender.id !== chrome.runtime.id ||
      sender.tab?.id === undefined ||
      !sender.url?.startsWith("http")
    )
      return;
    const reply = fromWebsite(message.message, {
      ...sender,
      origin: new URL(sender.url).origin,
    });
    if (!reply) return;
    void reply.then(respond);
    return true;
  });
}

chrome.tabs.onRemoved.addListener((id) => {
  void chrome.storage.session.remove(profileTabKey(id));
});
