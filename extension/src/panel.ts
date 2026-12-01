import type { Profile } from "./contracts.js";
import { JobView, restoreReview } from "./job.js";
import { ProfileView } from "./profile.js";
import { byId, status } from "./ui.js";

type View = "job" | "profile";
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
}

const jobView = new JobView(() => show("profile"));
const profileView = new ProfileView(async (profile) => {
  if (profile) await chrome.storage.local.set({ profile });
  else await chrome.storage.local.remove("profile");
  await chrome.storage.session.remove("review");
  jobView.load(profile);
  if (profile) show("job");
});

for (const tab of tabs) {
  tab.addEventListener("click", () => {
    if (byId("main").inert) return;
    show(tab.dataset.view === "job" ? "job" : "profile");
    status();
  });
}

async function start() {
  await chrome.storage.local.setAccessLevel({
    accessLevel: "TRUSTED_CONTEXTS",
  });
  const { profile } = (await chrome.storage.local.get("profile")) as {
    profile?: Profile;
  };
  profileView.load(profile);
  jobView.load(profile, profile ? await restoreReview(profile) : undefined);
  show(profile ? "job" : "profile");
}
void start()
  .catch(() => {
    status(
      "Could not open Alorun storage. Reload the extension and try again.",
      true,
    );
  })
  .finally(() => byId("main").setAttribute("aria-busy", "false"));
