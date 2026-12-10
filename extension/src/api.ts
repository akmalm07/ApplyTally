import { apiBase } from "./config.js";
import { noEligibility } from "./contracts.js";
import type {
  AccountSummary,
  Account,
  ChargeResult,
  Contact,
  Evidence,
  EvidenceIndex,
  LetterJob,
  LetterResult,
  Posting,
  ResumeDraft,
  WritingStyle,
  Profile,
  Analysis,
  ResumeSuggestions,
  ResumeCandidate,
  ServiceConfig,
} from "./contracts.js";
import { clearSession, sessionToken } from "./session.js";

const base = apiBase + "/v1";

/** The hosted service needs a signed-in account for this request. */
export class SignInRequired extends Error {}
/** Free applications are used and no usable card is on file. */
export class PaymentRequired extends Error {}

/** Fires "signin" when the service rejects the saved session. */
export const sessionEvents = new EventTarget();

const local = /^http:\/\/127\.0\.0\.1[:/]/.test(apiBase);

async function request(
  path: string,
  data?: unknown,
  method = data === undefined ? "GET" : "POST",
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (data !== undefined) headers["Content-Type"] = "application/json";
  const token = await sessionToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let response: Response;
  try {
    response = await fetch(base + path, {
      method,
      headers,
      body: data === undefined ? undefined : JSON.stringify(data),
      signal: AbortSignal.timeout(82000),
      credentials: "omit",
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("That request timed out. Try again.");
    }
    throw new Error(
      local
        ? "Could not reach ApplyTally. Start the Go backend and try again."
        : "Could not reach ApplyTally. Check your connection and try again.",
    );
  }
  if (!response.ok) {
    const result: { error?: string } = await response.json().catch(() => ({}));
    const message = result.error ?? "ApplyTally could not finish this request.";
    if (response.status === 401) {
      const hadSession = Boolean(token);
      await clearSession();
      if (!hadSession) throw new SignInRequired(message);
      sessionEvents.dispatchEvent(new Event("signin"));
      throw new SignInRequired(
        "Your session ended. Sign in, then try that again.",
      );
    }
    if (response.status === 402) throw new PaymentRequired(message);
    throw new Error(message);
  }
  return response;
}

let config: Promise<ServiceConfig> | undefined;

export const api = {
  config(): Promise<ServiceConfig> {
    config ??= request("/config")
      .then((response) => response.json() as Promise<ServiceConfig>)
      .catch((error: unknown) => {
        config = undefined;
        throw error;
      });
    return config;
  },
  async github(handle: string): Promise<Evidence[]> {
    return (await request("/import/github", { handle })).json();
  },
  async linkedin(file: {
    name: string;
    contents: string;
  }): Promise<Evidence[]> {
    if (file.contents.length > 240000)
      throw new Error("Choose a LinkedIn CSV under 240 KB.");
    return (
      await request("/import/linkedin", {
        filename: file.name,
        contents: file.contents,
      })
    ).json();
  },
  async index(evidence: Evidence[]): Promise<EvidenceIndex> {
    return (await request("/index", { evidence })).json();
  },
  async resumeSuggestions(
    input: { text: string } | { document: string },
  ): Promise<ResumeSuggestions> {
    return (await request("/import/resume", input)).json();
  },
  async analyze(
    page: Posting,
    profile: Profile,
    resumes: ResumeCandidate[] = [],
  ): Promise<Analysis> {
    return (
      await request("/analyze", {
        page,
        evidence: profile.evidence,
        index: profile.index,
        resumes: resumes.map(({ id, evidence }) => ({ id, evidence })),
        // Answers stay on ApplyTally's server; providers never see them.
        eligibility: {
          ...noEligibility,
          ...profile.eligibility,
          location: profile.contact.location,
        },
      })
    ).json();
  },
  /**
   * Renders a one-page résumé, without any AI provider: from a reviewed
   * draft, or laid out from profile entries as written.
   */
  async resume(
    contact: Contact,
    content: Evidence[] | ResumeDraft,
    format: "pdf" | "docx" = "pdf",
  ): Promise<Blob> {
    return (
      await request(
        "/resume",
        Array.isArray(content)
          ? { contact, evidence: content, format }
          : { contact, draft: content, format },
      )
    ).blob();
  },
  /** Writes a tailored résumé from the chosen entries, in the applicant's style. */
  async resumeDraft(
    job: LetterJob,
    evidence: Evidence[],
    contact: Contact,
    style?: WritingStyle,
  ): Promise<{ draft: ResumeDraft; notes: string[] }> {
    return (
      await request("/resume/draft", { job, evidence, contact, style })
    ).json();
  },
  /** Describes how the applicant writes, from a sample they wrote. */
  async style(sample: string): Promise<WritingStyle> {
    return (await request("/style", { sample })).json();
  },
  /** Drafts and style-checks cover letter paragraphs from the job and evidence. */
  async coverLetter(
    job: LetterJob,
    evidence: Evidence[],
    style?: WritingStyle,
  ): Promise<LetterResult> {
    return (await request("/cover-letter", { job, evidence, style })).json();
  },
  /** Builds the letter from the reviewed paragraphs, without any AI provider. */
  async coverLetterDocument(
    contact: Contact,
    job: LetterJob,
    paragraphs: string[],
    format: "pdf" | "docx" = "pdf",
  ): Promise<Blob> {
    return (
      await request("/cover-letter/document", {
        contact,
        job,
        paragraphs,
        format,
      })
    ).blob();
  },
  async startEmail(email: string): Promise<void> {
    await request("/auth/email/start", { email });
  },
  async verifyEmail(
    email: string,
    code: string,
  ): Promise<AccountSummary & { token: string }> {
    return (await request("/auth/email/verify", { email, code })).json();
  },
  async google(
    idToken: string,
    nonce: string,
  ): Promise<AccountSummary & { token: string }> {
    return (await request("/auth/google", { idToken, nonce })).json();
  },
  async signOut(): Promise<void> {
    await request("/auth/signout", {});
  },
  async account(): Promise<AccountSummary> {
    return (await request("/account")).json();
  },
  async recordApplication(input: {
    url: string;
    title: string;
    organization: string;
    location: string;
    tier: "autofill" | "tailored";
  }): Promise<ChargeResult> {
    return (await request("/applications", input)).json();
  },
  async redeem(code: string): Promise<{ account: Account }> {
    return (await request("/promo", { code })).json();
  },
  async websiteSession(): Promise<{ token: string; email: string }> {
    return (await request("/auth/website-session", {})).json();
  },
  async exportAccount(): Promise<Blob> {
    return (await request("/account/export")).blob();
  },
  async deleteAccount(confirm: string): Promise<void> {
    await request("/account/delete", { confirm });
  },
};
