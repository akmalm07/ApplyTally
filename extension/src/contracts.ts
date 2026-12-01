export const kinds = {
  experience: "Experience",
  education: "Education",
  project: "Project",
  skill: "Skill",
  certification: "Certification",
} as const;

export type Kind = keyof typeof kinds;
export type Source = "manual" | "github" | "linkedin" | "resume";

export interface ResumeSuggestions {
  name: string;
  email: string;
  evidence: Evidence[];
}

export interface Evidence {
  id: string;
  kind: Kind;
  source: Source;
  title: string;
  organization: string;
  dates: string;
  detail: string;
  url: string;
}

export interface Contact {
  name: string;
  email: string;
  phone: string;
  location: string;
  github: string;
  linkedin: string;
  website: string;
}

export interface EvidenceIndex {
  model: string;
  digest: string;
  vectors: number[][];
}

export interface Profile {
  contact: Contact;
  evidence: Evidence[];
  index: EvidenceIndex;
}

export interface ProfileDraft {
  contact: Contact;
  evidence: Evidence[];
}

export interface Posting {
  title: string;
  organization: string;
  location: string;
  text: string;
}

export interface Capture {
  url: string;
  posting: Posting;
}

export interface Analysis {
  job: Omit<Posting, "text"> & { requirements: Requirement[] };
  fitScore: number;
  matches: { requirement: Requirement; evidenceIds: string[] }[];
  ranks: string[];
  resume?: {
    bestId: string;
    coverage: number;
    needsTailoring: boolean;
    tailored?: Evidence[];
  };
}

export interface OriginalResume {
  name: string;
  data: string;
  format: "text" | "docx";
}

export interface ResumeVersion {
  id: string;
  name: string;
  evidence: Evidence[];
  createdAt: string;
  original?: OriginalResume;
  tailoredFor?: string;
  tailoredFrom?: string;
}

export type ResumeCandidate = Pick<ResumeVersion, "id" | "evidence">;

export interface ResumeSelection extends ResumeCandidate {
  name: string;
  tailored: boolean;
  saved: boolean;
  baseName?: string;
}

interface Requirement {
  text: string;
  importance: "required" | "preferred";
}

export interface Target {
  tabId: number;
  documentId: string;
  url: string;
}

export interface Review {
  target: Target;
  profileDigest: string;
  analysis: Analysis;
  resumeSelection?: ResumeSelection;
}

export interface ResumeFile {
  name: string;
  mime: string;
  base64: string;
}

export interface FillField {
  label: string;
  value: string;
  file: boolean;
}

export type FillAction =
  | { kind: "review"; url: string; contact: Contact; resume: ResumeFile }
  | { kind: "approve"; url: string; token: string };

export type FillResult =
  | { kind: "review"; token: string; fields: FillField[] }
  | { kind: "filled"; filled: string[]; skipped: string[] }
  | { kind: "error"; message: string };
