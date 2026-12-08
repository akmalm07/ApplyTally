import type {
  Contact,
  Eligibility,
  Evidence,
  OriginalResume,
  ProfileDraft,
  ResumeSuggestions,
} from "./contracts.js";

/** A LinkedIn export file, read as text before it is sent anywhere. */
export interface LinkedInFile {
  name: string;
  contents: string;
}

/**
 * What the profile editor needs from wherever it runs. In the extension these
 * call the API and browser storage directly; on the website they are passed
 * to the installed extension, which keeps the profile.
 */
export interface ProfileServices {
  github(handle: string): Promise<Evidence[]>;
  linkedin(file: LinkedInFile): Promise<Evidence[]>;
  resumeSuggestions(
    input: { text: string } | { document: string },
  ): Promise<ResumeSuggestions>;
  saveResume(
    name: string,
    evidence: Evidence[],
    original: OriginalResume,
  ): Promise<void>;
  /** Indexes and stores the profile. */
  save(
    contact: Contact,
    evidence: Evidence[],
    eligibility: Eligibility,
  ): Promise<void>;
  /** Removes the profile and the résumé library. */
  clear(): Promise<void>;
  /** Keeps unsaved edits for the session. */
  keepDraft(draft: ProfileDraft): Promise<void>;
}

/** Reads a LinkedIn CSV chosen in a file input. */
export async function readLinkedInFile(file: File): Promise<LinkedInFile> {
  if (file.size > 240000)
    throw new Error("Choose a LinkedIn CSV under 240 KB.");
  return { name: file.name, contents: await file.text() };
}
