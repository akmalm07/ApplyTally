export const kinds = {
  experience: "Experience",
  education: "Education",
  project: "Project",
  skill: "Skill",
  certification: "Certification",
} as const;

export type Kind = keyof typeof kinds;
export type Source = "manual" | "github" | "linkedin" | "resume" | "assistant";

export interface ResumeSuggestions {
  name: string;
  email: string;
  phone?: string;
  location?: string;
  github?: string;
  linkedin?: string;
  website?: string;
  evidence: Evidence[];
  /** The résumé text as read, for the applicant to check. */
  text?: string;
}

/** How the applicant writes, derived from a sample they wrote themselves. */
export interface WritingStyle {
  voice: string;
  traits: string[];
  phrases: string[];
  avoid: string[];
  excerpts: string[];
  metrics: {
    words: number;
    sentenceWords: number;
    contractions: number;
    firstPerson: number;
    dashes: number;
    exclamations: number;
    semicolons: number;
  };
  vocabulary: string[];
}

export interface Writing {
  /** Between 100 and 5,000 words the applicant wrote themselves. */
  sample: string;
  style?: WritingStyle;
}

export interface DraftEntry {
  evidenceId: string;
  title: string;
  organization: string;
  location: string;
  dates: string;
  stack: string;
  url: string;
  bullets: string[];
}

/** A one-page résumé ready to render. */
export interface ResumeDraft {
  summary: string;
  education: DraftEntry[];
  skills: { label: string; items: string }[];
  experience: DraftEntry[];
  projects: DraftEntry[];
  leadership: DraftEntry[];
  certifications: DraftEntry[];
}

export interface LetterResult {
  paragraphs: string[];
  /** 0–100 match with the applicant's writing style; -1 without a sample. */
  styleScore: number;
  notes: string[];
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

export type Answer = "" | "yes" | "no";

/**
 * The applicant's own answers, used only to tell them whether a job suits
 * them. They are never entered into application forms.
 */
export interface Eligibility {
  /** Can you work outside your city? */
  flexibleLocation: Answer;
  /** Do you have work authorization in the job's country? */
  workAuthorization: Answer;
  /** Will you need visa sponsorship to work in the job's country? */
  needsSponsorship: Answer;
}

export const noEligibility: Eligibility = {
  flexibleLocation: "",
  workAuthorization: "",
  needsSponsorship: "",
};

export interface EvidenceIndex {
  model: string;
  digest: string;
  vectors: number[][];
}

export interface Profile {
  contact: Contact;
  evidence: Evidence[];
  index: EvidenceIndex;
  eligibility?: Eligibility;
  writing?: Writing;
}

export interface ProfileDraft {
  contact: Contact;
  evidence: Evidence[];
  eligibility?: Eligibility;
  writing?: Writing;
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

export interface Workplace {
  arrangement: "onsite" | "hybrid" | "remote" | "unspecified";
  arrangementQuote: string;
  sponsorship: "offered" | "not_offered" | "unspecified";
  sponsorshipQuote: string;
  authorization: "required" | "unspecified";
  authorizationQuote: string;
}

export interface EligibilityCheck {
  topic: "location" | "authorization" | "sponsorship";
  status: "fit" | "conflict" | "unknown";
  detail: string;
  quote?: string;
}

export interface Analysis {
  job: Omit<Posting, "text"> & {
    requirements: Requirement[];
    workplace?: Workplace;
  };
  fitScore: number;
  /** The evidence match before an eligibility conflict caps it. */
  qualificationScore?: number;
  eligibility?: EligibilityCheck[];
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
  format: "text" | "docx" | "pdf";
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

export interface Requirement {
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

/** One document, the page or a frame inside it, holding a form to fill. */
export interface FormTarget extends Target {
  frameId: number;
  /** The tab's address when the form was found. */
  topUrl: string;
}

export interface Review {
  target: Target;
  profileDigest: string;
  analysis: Analysis;
  resumeSelection?: ResumeSelection;
}

export interface ApplicationStep {
  host: string;
  url: string;
  filled: string[];
  at: number;
}

/**
 * Progress on one application, kept for the browser session so a form that
 * spans several steps or pages continues with the same documents.
 */
export interface ApplicationProgress {
  /** The page mark of the analyzed job page, identifying the review. */
  review: string;
  tabId: number;
  selected: string[];
  coverLetter?: string[];
  /** The tailored résumé written for this job, when there is one. */
  resume?: ResumeDraft;
  steps: ApplicationStep[];
}

export interface ResumeFile {
  name: string;
  mime: string;
  base64: string;
  /** The same document as Word, for upload fields that refuse PDF. */
  alternate?: ResumeFile;
}

export interface FillField {
  label: string;
  value: string;
  file: boolean;
  /** Which document or detail fills the field. */
  key?: string;
}

/** The part of an analyzed job a cover letter needs. */
export interface LetterJob {
  title: string;
  organization: string;
  requirements: Requirement[];
}

export interface CoverLetterFill {
  file: ResumeFile;
  text: string;
}

/** What one document offers to fill, found without changing anything. */
export interface FormScan {
  kind: "scan";
  url: string;
  pageMark: string;
  /** Confidence that the best form here is the application; 0 when none. */
  score: number;
  /** Contact fields in the best form that ApplyTally can fill. */
  fields: string[];
  resume: boolean;
  cover: "" | "file" | "text";
  /** Two forms here look equally like the application. */
  ambiguous: boolean;
  /** Origins of visible frames from other sites in this document. */
  frames: string[];
}

export type FillAction =
  | { kind: "scan"; continuing: boolean }
  | {
      kind: "review";
      url: string;
      contact: Contact;
      resume: ResumeFile;
      coverLetter?: CoverLetterFill;
      /** A later step of an application already in progress. */
      continuing: boolean;
    }
  // "check" validates an approval without writing, so billing never precedes
  // a fill that would be refused.
  | { kind: "check"; url: string; token: string }
  | { kind: "approve"; url: string; token: string };

export type FillResult =
  | FormScan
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
