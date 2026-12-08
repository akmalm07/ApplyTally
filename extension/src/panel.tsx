import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AccountView, money } from "./account.js";
import { api, PaymentRequired, sessionEvents } from "./api.js";
import { browser } from "./config.js";
import type { Profile, ProfileDraft, Review } from "./contracts.js";
import { JobView, restoreReview, type Tier } from "./job.js";
import { ProfileView } from "./profile.js";
import { localProfileServices } from "./profile-store.js";
import { ResumeLibraryView } from "./resume-library.js";
import { sessionEmail, sessionToken } from "./session.js";
import { ActivityProvider, useActivity } from "./ui.js";

const tabs = [
  ["job", "Job"],
  ["resumes", "Résumés"],
  ["profile", "Profile"],
  ["account", "Account"],
] as const;
type View = (typeof tabs)[number][0];

function requestedView(): View | undefined {
  const view = new URLSearchParams(location.search).get("view");
  return tabs.find(([name]) => name === view)?.[0];
}

function Panel() {
  const { busy, message, error, status } = useActivity();
  const [starting, setStarting] = useState(true);
  const [view, setView] = useState<View>();
  const [profile, setProfile] = useState<Profile>();
  const [draft, setDraft] = useState<ProfileDraft>();
  const [suggestedEmail, setSuggestedEmail] = useState<string>();
  const [initialReview, setInitialReview] = useState<Review>();
  const [jobRevision, setJobRevision] = useState(0);
  const [profileRevision, setProfileRevision] = useState(0);
  const [accountVersion, setAccountVersion] = useState(0);
  const [accountVisit, setAccountVisit] = useState(0);
  const [focusRequest, setFocusRequest] = useState<{
    target: "title" | "resume";
  }>();

  const show = useCallback((next: View) => {
    setFocusRequest(undefined);
    setView(next);
    if (next === "account") setAccountVisit((count) => count + 1);
  }, []);

  useEffect(() => {
    async function start() {
      // Chrome only: keep stored profiles away from injected page scripts.
      await chrome.storage.local.setAccessLevel?.({
        accessLevel: "TRUSTED_CONTEXTS",
      });
      const [stored, session] = await Promise.all([
        chrome.storage.local.get<{ profile?: Profile }>("profile"),
        chrome.storage.session.get<{ profileDraft?: ProfileDraft }>(
          "profileDraft",
        ),
      ]);
      const current = stored.profile;
      const restored = current ? await restoreReview(current) : undefined;
      const signIn = await api
        .config()
        .then(async (config) => config.auth && !(await sessionToken()))
        .catch(() => false);
      if (!signIn) setSuggestedEmail(await sessionEmail());
      setProfile(current);
      setDraft(session.profileDraft);
      setInitialReview(restored);
      setJobRevision((count) => count + 1);
      setProfileRevision((count) => count + 1);
      show(
        signIn
          ? "account"
          : (requestedView() ??
              (current && !session.profileDraft ? "job" : "profile")),
      );
    }
    void start()
      .catch(() => {
        status(
          "Could not open ApplyTally storage. Reload the extension and try again.",
          true,
        );
      })
      .finally(() => setStarting(false));
  }, [show, status]);

  useEffect(() => {
    const expired = () => {
      setAccountVersion((count) => count + 1);
      show("account");
    };
    sessionEvents.addEventListener("signin", expired);
    return () => sessionEvents.removeEventListener("signin", expired);
  }, [show]);

  async function bill(review: Review, tier: Tier): Promise<string> {
    const config = await api.config();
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
      setAccountVersion((count) => count + 1);
      if (result.duplicate)
        return "This job is already counted. No new charge.";
      if (result.account.unlimitedAccess)
        return "Covered by your promo. No charge.";
      if (result.free)
        return `Free application. ${result.account.freeRemaining} free left.`;
      return result.chargedCents
        ? `${money(result.chargedCents)} added to this month.`
        : "Monthly cap reached. No charge.";
    } catch (error) {
      if (error instanceof PaymentRequired) {
        setAccountVersion((count) => count + 1);
        show("account");
      }
      throw error;
    }
  }

  function resetJob() {
    setInitialReview(undefined);
    setJobRevision((count) => count + 1);
  }

  async function invalidateResumeReview() {
    await chrome.storage.session.remove("review");
    resetJob();
  }

  async function saveProfile(next: Profile | undefined) {
    setProfile(next);
    setDraft(undefined);
    setSuggestedEmail(undefined);
    setProfileRevision((count) => count + 1);
    resetJob();
    if (next) show("job");
  }
  // Services are created once and always call the latest saveProfile.
  const latestSave = useRef(saveProfile);
  latestSave.current = saveProfile;
  const profileServices = useMemo(
    () => localProfileServices((next) => latestSave.current(next)),
    [],
  );

  return (
    <div className="shell">
      <header className="top">
        <strong className="brand">
          <img src="icons/applytally-48.png" alt="" width={30} height={30} />{" "}
          ApplyTally
        </strong>
        <nav aria-label="Extension">
          {tabs.map(([tab, label]) => (
            <button
              type="button"
              className="tab"
              data-view={tab}
              key={tab}
              aria-current={tab === view ? "page" : undefined}
              onClick={() => {
                if (busy) return;
                show(tab);
                status();
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>
      <div
        id="status"
        className={error ? "status error" : "status"}
        role={error ? "alert" : "status"}
        aria-live="polite"
      >
        {message}
      </div>
      <main id="main" aria-busy={starting || busy} inert={busy}>
        <section id="job-view" hidden={view !== "job"}>
          <div id="job-content">
            <JobView
              key={jobRevision}
              profile={profile}
              initialReview={initialReview}
              bill={bill}
              showProfile={() => {
                show("profile");
                setFocusRequest({ target: "title" });
                status();
              }}
              showLibrary={() => show("resumes")}
            />
          </div>
        </section>
        <section id="account-view" hidden={view !== "account"}>
          <div id="account-content">
            <AccountView
              active={view === "account"}
              version={accountVersion}
              visit={accountVisit}
              onChange={(email) => {
                if (email) {
                  setSuggestedEmail(email);
                  show(profile ? "job" : "profile");
                } else {
                  setSuggestedEmail(undefined);
                  show("account");
                }
              }}
            />
          </div>
        </section>
        <section id="resumes-view" hidden={view !== "resumes"}>
          <ResumeLibraryView
            active={view === "resumes"}
            contact={profile?.contact}
            changed={invalidateResumeReview}
            add={() => {
              show("profile");
              setFocusRequest({ target: "resume" });
            }}
          />
        </section>
        <section id="profile-view" hidden={view !== "profile"}>
          <ProfileView
            key={profileRevision}
            profile={profile}
            draft={draft}
            suggestedEmail={suggestedEmail}
            focusRequest={focusRequest}
            services={profileServices}
            savedVersion={async () => {
              await invalidateResumeReview();
              show("resumes");
            }}
          />
        </section>
      </main>
    </div>
  );
}

// The toolbar popup has no tab of its own; the panel opened as a page does.
let inTab = false;
void chrome.tabs.getCurrent().then((tab) => {
  inTab = Boolean(tab);
  if (tab) document.documentElement.dataset.surface = "tab";
});

// Firefox closes the toolbar popup when a file picker opens, losing the
// choice. There, file pickers continue in a tab on the same view; unsaved
// profile edits are kept in session storage, so the tab resumes them.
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
      const view = document
        .querySelector('section[id$="-view"]:not([hidden])')
        ?.id.replace(/-view$/, "");
      const url = new URL(chrome.runtime.getURL("panel.html"));
      if (view) url.searchParams.set("view", view);
      void chrome.tabs.create({ url: url.href }).then(() => window.close());
    },
    true,
  );
}

createRoot(document.body).render(
  <ActivityProvider>
    <Panel />
  </ActivityProvider>,
);
