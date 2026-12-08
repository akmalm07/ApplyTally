import { api } from "./api.js";
import type { Profile } from "./contracts.js";
import type { ProfileServices } from "./profile-services.js";
import { clearResumeLibrary, saveImportedResume } from "./resume-library.js";

/** Saves or removes the profile in this browser, as the panel and the website do. */
export async function storeProfile(next: Profile | undefined) {
  if (next) await chrome.storage.local.set({ profile: next });
  else {
    await chrome.storage.local.remove("profile");
    await clearResumeLibrary();
  }
  // A saved profile replaces any unsaved draft and the current job review.
  await chrome.storage.session.remove([
    "review",
    "profileDraft",
    "application",
  ]);
}

/** Profile services that work directly in the extension. */
export function localProfileServices(
  changed: (next: Profile | undefined) => Promise<void>,
): ProfileServices {
  return {
    github: (handle) => api.github(handle),
    linkedin: (file) => api.linkedin(file),
    resumeSuggestions: (input) => api.resumeSuggestions(input),
    saveResume: (name, evidence, original) =>
      saveImportedResume(name, evidence, original),
    async save(contact, evidence, eligibility) {
      const next: Profile = {
        contact,
        evidence,
        eligibility,
        index: await api.index(evidence),
      };
      await storeProfile(next);
      await changed(next);
    },
    async clear() {
      await storeProfile(undefined);
      await changed(undefined);
    },
    keepDraft: (profileDraft) => chrome.storage.session.set({ profileDraft }),
  };
}
