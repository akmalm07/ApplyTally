import type {
  Writing,
  WritingStyle,
  Answer,
  Contact,
  Eligibility,
  Evidence,
  Kind,
} from "./contracts.js";

/** Accepts an HTTPS address without credentials, or nothing. */
export function httpsLink(value: string, label: string): string {
  if (!value) return "";
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.href.length > 500
  ) {
    throw new Error(`Enter a valid HTTPS address for ${label}.`);
  }
  return url.href;
}

/** Accepts a GitHub username or profile URL and returns the username. */
export function githubHandle(value: string): string {
  const url = URL.parse(value);
  const handle = url
    ? /^(www\.)?github\.com$/i.test(url.hostname) &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port
      ? /^\/([^/]+)\/?$/.exec(url.pathname)?.[1]
      : undefined
    : value;
  if (
    !handle ||
    !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(handle) ||
    handle.includes("--")
  ) {
    throw new Error("Enter a GitHub username or profile URL.");
  }
  return handle;
}

const contactLimits: Record<keyof Contact, number> = {
  name: 120,
  email: 200,
  phone: 55,
  location: 100,
  github: 500,
  linkedin: 500,
  website: 500,
};

/** Trims and checks contact details before they are saved. */
export function cleanContact(input: Partial<Record<keyof Contact, unknown>>) {
  const take = (key: keyof Contact) => {
    const value = input[key];
    if (value !== undefined && typeof value !== "string")
      throw new Error("The contact details are not valid.");
    const text = (value ?? "").trim();
    if (text.length > contactLimits[key])
      throw new Error("A contact detail is too long.");
    return text;
  };
  const repository = take("github");
  const contact: Contact = {
    name: take("name"),
    email: take("email"),
    phone: take("phone"),
    location: take("location"),
    github: repository ? `https://github.com/${githubHandle(repository)}` : "",
    linkedin: httpsLink(take("linkedin"), "LinkedIn"),
    website: httpsLink(take("website"), "your portfolio"),
  };
  if (!contact.name) throw new Error("Enter your name.");
  return contact;
}

/** Keeps only yes, no or unanswered for each eligibility question. */
export function cleanEligibility(input: unknown): Eligibility {
  const value = (input ?? {}) as Record<string, unknown>;
  const answer = (key: keyof Eligibility): Answer => {
    const given = value[key] ?? "";
    if (given !== "" && given !== "yes" && given !== "no")
      throw new Error("Answer the eligibility questions with yes or no.");
    return given;
  };
  return {
    flexibleLocation: answer("flexibleLocation"),
    workAuthorization: answer("workAuthorization"),
    needsSponsorship: answer("needsSponsorship"),
  };
}

const sources = new Set([
  "manual",
  "github",
  "linkedin",
  "resume",
  "assistant",
]);
const kindNames = new Set([
  "experience",
  "education",
  "project",
  "skill",
  "certification",
]);
const encoder = new TextEncoder();

function boundedText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    encoder.encode(value).length <= max &&
    !value.includes("\0")
  );
}

/**
 * Checks profile entries received from outside the extension, with the same
 * limits the API applies, and returns copies holding only known fields.
 */
export function cleanEvidence(input: unknown, allowEmpty = false): Evidence[] {
  const invalid = new Error(
    "Check entry titles, lengths, links and duplicate entries.",
  );
  if (!Array.isArray(input) || input.length > maxProfileEntries) throw invalid;
  if (!allowEmpty && !input.length)
    throw new Error(
      "Add at least one experience, education, skill, or project entry.",
    );
  const seen = new Set<string>();
  return input.map((raw: unknown) => {
    const item = (raw ?? {}) as Record<string, unknown>;
    if (
      typeof item.id !== "string" ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) ||
      seen.has(item.id) ||
      !kindNames.has(item.kind as string) ||
      !sources.has(item.source as string) ||
      !boundedText(item.title, 250) ||
      !item.title.trim() ||
      !boundedText(item.organization ?? "", 250) ||
      !boundedText(item.dates ?? "", 180) ||
      !boundedText(item.detail ?? "", 2000) ||
      !boundedText(item.url ?? "", 500)
    )
      throw invalid;
    seen.add(item.id);
    return {
      id: item.id,
      kind: item.kind as Kind,
      source: item.source as Evidence["source"],
      title: item.title,
      organization: (item.organization as string | undefined) ?? "",
      dates: (item.dates as string | undefined) ?? "",
      detail: (item.detail as string | undefined) ?? "",
      url: httpsLink(
        (item.url as string | undefined) ?? "",
        "the evidence link",
      ),
    };
  });
}

/** The most entries a profile holds, as the API allows. */
export const maxProfileEntries = 80;
export const minSampleWords = 100;
export const maxSampleWords = 5000;

export function countWords(text: string): number {
  return text.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu)?.length ?? 0;
}

function stringList(value: unknown, count: number, max: number): string[] {
  if (!Array.isArray(value) || value.length > count) throw new Error();
  return value.map((item) => {
    if (!boundedText(item, max)) throw new Error();
    return item;
  });
}

/**
 * Checks a writing sample and its derived style. An empty sample is allowed;
 * any other must be 100 to 5,000 words.
 */
export function cleanWriting(input: unknown): Writing | undefined {
  if (input === undefined || input === null) return undefined;
  const value = input as Record<string, unknown>;
  if (!boundedText(value.sample ?? "", 45000))
    throw new Error("Your writing sample is too long.");
  const sample = ((value.sample as string | undefined) ?? "").trim();
  if (!sample) return undefined;
  const words = countWords(sample);
  if (words < minSampleWords || words > maxSampleWords)
    throw new Error(
      `Your writing sample has ${words} words. Write between ${minSampleWords} and ${maxSampleWords}.`,
    );
  if (value.style === undefined) return { sample };
  try {
    const style = value.style as Record<string, unknown>;
    const metrics = (style.metrics ?? {}) as Record<string, unknown>;
    const number = (key: string) => {
      const n = metrics[key];
      if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 10000)
        throw new Error();
      return n;
    };
    if (!boundedText(style.voice, 800)) throw new Error();
    const clean: WritingStyle = {
      voice: style.voice,
      traits: stringList(style.traits, 10, 240),
      phrases: stringList(style.phrases, 16, 120),
      avoid: stringList(style.avoid, 10, 200),
      excerpts: stringList(style.excerpts, 4, 900),
      vocabulary: stringList(style.vocabulary, 4000, 60),
      metrics: {
        words: number("words"),
        sentenceWords: number("sentenceWords"),
        contractions: number("contractions"),
        firstPerson: number("firstPerson"),
        dashes: number("dashes"),
        exclamations: number("exclamations"),
        semicolons: number("semicolons"),
      },
    };
    return { sample, style: clean };
  } catch {
    return { sample };
  }
}
