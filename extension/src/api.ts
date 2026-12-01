import type {
  Contact,
  Evidence,
  EvidenceIndex,
  Posting,
  Profile,
  Analysis,
  ResumeSuggestions,
  ResumeCandidate,
} from "./contracts.js";

const base = "http://127.0.0.1:3210/v1";

async function request(path: string, data: unknown): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(82000),
      credentials: "omit",
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error("That request timed out. Try again.");
    }
    throw new Error(
      "Could not reach Alorun. Start the Go backend and try again.",
    );
  }
  if (!response.ok) {
    const result: { error?: string } = await response.json().catch(() => ({}));
    throw new Error(result.error ?? "Alorun could not finish this request.");
  }
  return response;
}

export const api = {
  async github(handle: string): Promise<Evidence[]> {
    return (await request("/import/github", { handle })).json();
  },
  async linkedin(file: File): Promise<Evidence[]> {
    if (file.size > 240000)
      throw new Error("Choose a LinkedIn CSV under 240 KB.");
    return (
      await request("/import/linkedin", {
        filename: file.name,
        contents: await file.text(),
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
      })
    ).json();
  },
  async resume(contact: Contact, evidence: Evidence[]): Promise<Blob> {
    return (await request("/resume", { contact, evidence })).blob();
  },
};
