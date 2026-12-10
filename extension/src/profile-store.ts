import { api } from "./api.js";
import type {
  Contact,
  Eligibility,
  Evidence,
  Profile,
  Writing,
} from "./contracts.js";
import type { ProfileServices, ResumeSummary } from "./profile-services.js";
import {
  clearResumeLibrary,
  loadResumeLibrary,
  removeResumeVersion,
  saveImportedResume,
} from "./resume-library.js";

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

/**
 * Builds and stores a profile. A writing sample that changed is described
 * again so drafts follow it; an unchanged one keeps its description.
 */
export async function saveProfile(
  contact: Contact,
  evidence: Evidence[],
  eligibility: Eligibility | undefined,
  writing: Writing | undefined,
): Promise<Profile> {
  const { profile: previous } = await chrome.storage.local.get<{
    profile?: Profile;
  }>("profile");
  let kept: Writing | undefined;
  if (writing?.sample) {
    kept =
      previous?.writing?.style && previous.writing.sample === writing.sample
        ? previous.writing
        : { sample: writing.sample, style: await api.style(writing.sample) };
  }
  const next: Profile = {
    contact,
    evidence,
    ...(eligibility && { eligibility }),
    ...(kept && { writing: kept }),
    index: await api.index(evidence),
  };
  await storeProfile(next);
  return next;
}

export async function listResumes(): Promise<ResumeSummary[]> {
  return (await loadResumeLibrary()).map((version) => ({
    id: version.id,
    name: version.name,
    format: version.original?.format ?? "tailored",
    entries: version.evidence.length,
    createdAt: version.createdAt,
  }));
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
    resumes: listResumes,
    removeResume: removeResumeVersion,
    async save(contact, evidence, eligibility, writing) {
      await changed(await saveProfile(contact, evidence, eligibility, writing));
    },
    async clear() {
      await storeProfile(undefined);
      await changed(undefined);
    },
    keepDraft: (profileDraft) => chrome.storage.session.set({ profileDraft }),
  };
}
