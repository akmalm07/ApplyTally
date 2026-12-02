import { AccountView, money } from "./account.js";
import { api, PaymentRequired, SignInRequired, sessionEvents } from "./api.js";
import type { Profile, ProfileDraft, Review } from "./contracts.js";
import { JobView, restoreReview, type Tier } from "./job.js";
import { ProfileView } from "./profile.js";
import { clearResumeLibrary, ResumeLibraryView } from "./resume-library.js";
import { browser } from "./config.js";
import { sessionEmail } from "./session.js";
import { byId, status } from "./ui.js";

type View = "job" | "profile" | "resumes" | "account";
let currentProfile: Profile | undefined;
const tabs = Array.from(
  document.querySelectorAll<HTMLButtonElement>("button[data-view]"),
);

function show(view: View) {
  for (const tab of tabs) {
    if (tab.dataset.view === view) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  byId("job-view").hidden = view !== "job";
  byId("profile-view").hidden = view !== "profile";
  byId("resumes-view").hidden = view !== "resumes";
  byId("account-view").hidden = view !== "account";
  if (view === "account") {
    void account
      .render()
      .catch(() => status("Could not open your account.", true));
  }
  if (view === "resumes") {
    void library
      .render()
      .catch(() => status("Could not open the résumé library.", true));
  }
}

const account = new AccountView(() => {
  void sessionEmail().then((email) => profileView.suggestEmail(email));
  void account.needsSignIn().then((needed) => {
    show(needed ? "account" : currentProfile ? "job" : "profile");
  });
});

/** Records a billable application and returns a short note for the status line. */
async function bill(review: Review, tier: Tier): Promise<string> {
  const config = await account.loadConfig();
  if (!config.billing) return "";
  try {
    const { job } = review.analysis;
    const result = await api.recordApplication({
      url: review.target.url,
      title: job.title,
      organization: job.organization,
      location: job.location,
      tier,
    });
    account.update(result.account);
    account.invalidate();
    if (result.duplicate) return "This job is already counted. No new charge.";
    if (result.free)
      return `Free application. ${result.account.freeRemaining} free left.`;
    return result.chargedCents
      ? `${money(result.chargedCents)} added to this month.`
      : "Monthly cap reached. No charge.";
  } catch (error) {
    if (error instanceof PaymentRequired) {
      account.invalidate();
      show("account");
    }
    throw error;
  }
}

const jobView = new JobView(
  () => {
    show("profile");
    status();
    window.scrollTo(0, 0);
    byId("profile-title").focus();
  },
  () => show("resumes"),
  bill,
);
async function invalidateResumeReview() {
  await chrome.storage.session.remove("review");
  jobView.load(currentProfile);
}
const library = new ResumeLibraryView(
  () => {
    show("profile");
    const importer = byId<HTMLDetailsElement>("resume-import");
    importer.open = true;
    importer.scrollIntoView({ block: "start" });
    byId("resume-text").focus();
  },
  () => currentProfile?.contact,
  invalidateResumeReview,
);
const profileView = new ProfileView(
  async (profile) => {
    if (profile) await chrome.storage.local.set({ profile });
    else {
      await chrome.storage.local.remove("profile");
      await clearResumeLibrary();
    }
    await chrome.storage.session.remove(["review", "profileDraft"]);
    currentProfile = profile;
    jobView.load(profile);
    if (profile) show("job");
  },
  async () => {
    await invalidateResumeReview();
    show("resumes");
  },
);

// An expired or revoked session sends the applicant to sign in; the failed
// action's status message tells them to repeat it afterwards.
sessionEvents.addEventListener("signin", () => {
  account.invalidate();
  show("account");
});

for (const tab of tabs) {
  tab.addEventListener("click", () => {
    if (byId("main").inert) return;
    const view = tab.dataset.view;
    if (
      view === "job" ||
      view === "profile" ||
      view === "resumes" ||
      view === "account"
    )
      show(view);
    status();
  });
}

// The toolbar popup has no tab of its own; the panel opened as a page does.
let inTab = false;
void chrome.tabs.getCurrent().then((tab) => {
  inTab = Boolean(tab);
  if (tab) document.documentElement.dataset.surface = "tab";
});

// Firefox can close the toolbar popup when a file picker opens, losing the
// choice. There, file pickers continue in a tab; the profile draft is kept in
// session storage, so the tab resumes where the popup was.
if (browser === "firefox") {
  document.addEventListener(
    "click",
    (event) => {
      const input = event.target;
      if (
        inTab ||
        !(input instanceof HTMLInputElement) ||
        input.type !== "file"
      )
        return;
      event.preventDefault();
      const view = (["job", "profile", "resumes", "account"] as const).find(
        (name) => !byId(`${name}-view`).hidden,
      );
      const url = new URL(chrome.runtime.getURL("panel.html"));
      if (view) url.searchParams.set("view", view);
      void chrome.tabs.create({ url: url.href }).then(() => window.close());
    },
    true,
  );
}

function requestedView(): View | undefined {
  const view = new URLSearchParams(location.search).get("view");
  return view === "job" ||
    view === "profile" ||
    view === "resumes" ||
    view === "account"
    ? view
    : undefined;
}

async function start() {
  // Chrome only: keep stored profiles away from injected page scripts.
  await chrome.storage.local.setAccessLevel?.({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  const [stored, draft] = await Promise.all([
    chrome.storage.local.get<{ profile?: Profile }>("profile"),
    chrome.storage.session.get<{ profileDraft?: ProfileDraft }>("profileDraft"),
  ]);
  const profile = stored.profile;
  currentProfile = profile;
  profileView.load(profile, draft.profileDraft);
  jobView.load(profile, profile ? await restoreReview(profile) : undefined);
  const signIn = await account.needsSignIn().catch(() => false);
  if (!signIn) profileView.suggestEmail(await sessionEmail());
  show(
    signIn
      ? "account"
      : (requestedView() ??
          (profile && !draft.profileDraft ? "job" : "profile")),
  );
}
void start()
  .catch(() => {
    status(
      "Could not open ApplyTally storage. Reload the extension and try again.",
      true,
    );
  })
  .finally(() => byId("main").setAttribute("aria-busy", "false"));
