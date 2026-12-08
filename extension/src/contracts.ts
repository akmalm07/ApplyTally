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
  /** Random per-document value kept in the extension's isolated world. */
  pageMark: string;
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
  /** The job page, without query or fragment, this copy was tailored for. */
  tailoredUrl?: string;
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
  /** Chrome's document ID. Firefox does not report one. */
  documentId?: string;
  /** Works in every browser: the page's isolated-world mark at capture. */
  pageMark: string;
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
  // "check" validates an approval without writing, so billing never precedes
  // a fill that would be refused.
  | { kind: "check"; url: string; token: string }
  | { kind: "approve"; url: string; token: string };

export type FillResult =
  | { kind: "review"; token: string; fields: FillField[] }
  | { kind: "ready" }
  | { kind: "filled"; filled: string[]; skipped: string[] }
  | { kind: "error"; message: string };

export interface Pricing {
  freeApplications: number;
  autofillCents: number;
  tailoredCents: number;
  monthlyCapCents: number;
}

export interface ServiceConfig {
  auth: boolean;
  billing: boolean;
  googleClientId?: string;
  /** A separate OAuth client for the extension, when the server sets one. */
  googleExtensionClientId?: string;
  siteUrl?: string;
  pricing?: Pricing;
}

export interface Account {
  email: string;
  google: boolean;
  applications: number;
  freeLimit: number;
  freeRemaining: number;
  freeResetsAt?: number;
  month: string;
  monthCents: number;
  monthCount: number;
  monthCreditCents: number;
  paymentReady: boolean;
  pastDue: boolean;
  creditCents: number;
  cardBrand?: string;
  cardLast4?: string;
  /** Which of credits and a saved card pays first when both are present. */
  payFirst?: "credits" | "card";
  promo: string;
  unlimitedAccess?: boolean;
  pricing: Pricing;
}

export interface Application {
  id: string;
  title: string;
  organization: string;
  location: string;
  url: string;
  tier: "autofill" | "tailored";
  free: boolean;
  chargedCents: number;
  updated: number;
}

export interface AccountSummary {
  account: Account;
  applications: Application[];
}

export interface ChargeResult {
  applicationId: string;
  tier: "autofill" | "tailored";
  duplicate: boolean;
  free: boolean;
  chargedCents: number;
  account: Account;
}
