import type { Evidence, Requirement, ResumeDraft } from "./contracts.js";

/**
 * Résumé check: which of the job's requirements the résumé names in words.
 * It compares wording only, in the browser, and says nothing about whether
 * the applicant qualifies.
 */
export interface Coverage {
  requirement: Requirement;
  status: "named" | "available" | "related" | "missing";
  /** The entry that names it, or the closest one by meaning. */
  entry?: Evidence;
  /** The requirement states an amount, which wording cannot settle. */
  amount: boolean;
}

const token = /[\p{L}\p{N}]+(?:[.+#-][\p{L}\p{N}]+|[+#]+)*/gu;
const ignored = new Set(
  (
    "a an and are as at be by for from have in is it its must of on or our the that this to we will with you your " +
    "year experience knowledge required preferred requirement strong excellent proven solid good ability able skill " +
    "familiarity familiar proficiency proficient expert expertise understanding working professional minimum least plus " +
    "nice such similar related other etc including using use field tool completed relevant hands-on demonstrated"
  ).split(" "),
);

/** Folds plurals as the server's matching does (backend/retrieval.go). */
function singular(word: string): string {
  if (word.length < 4 || !/^\p{L}+$/u.test(word) || !/[^su]s$/.test(word))
    return word;
  return word.length > 5 && word.endsWith("ies")
    ? word.slice(0, -3) + "y"
    : word.slice(0, -1);
}

function words(text: string): Set<string> {
  const found = text
    .toLowerCase()
    .replace(/['’]s\b/g, "")
    .match(token);
  return new Set(
    (found ?? [])
      .map(singular)
      .filter((word) => !ignored.has(word) && !/^\d[\d.,+%-]*$/.test(word)),
  );
}

/** Spells out a degree, so "B.S." answers "bachelor's degree". */
function degree(title: string): string {
  if (/\b(ph\.?\s?d|doctor)/i.test(title)) return "phd doctorate degree";
  if (/\bmaster|\bM\.?\s?(S|A|Eng|Ed|Sc)\b|\bMBA\b/.test(title))
    return "master degree";
  if (/\bbachelor|\bB\.?\s?(S|A|Eng|Ed|Sc)(N)?\b/i.test(title))
    return "bachelor degree";
  return /\bassociate/i.test(title) ? "associate degree" : "";
}

function resumeWords(resume: ResumeDraft): Set<string> {
  const entries = [
    ...resume.education,
    ...resume.experience,
    ...resume.projects,
    ...resume.leadership,
    ...resume.certifications,
  ];
  return words(
    [
      resume.summary,
      ...resume.skills.flatMap((group) => [group.label, group.items]),
      ...entries.flatMap((entry) => [
        entry.title,
        entry.organization,
        entry.stack,
        ...entry.bullets,
      ]),
      ...resume.education.map((entry) => degree(entry.title)),
    ].join("\n"),
  );
}

export function checkCoverage(
  requirements: Requirement[],
  resume: ResumeDraft,
  evidence: Evidence[],
  /** The fit check's best entry for each requirement, matched by meaning. */
  closest: (Evidence | undefined)[] = [],
): Coverage[] {
  const shown = resumeWords(resume);
  const entries = evidence.map((entry) => ({
    entry,
    words: words(
      [
        entry.title,
        entry.organization,
        entry.detail,
        entry.kind === "education" ? degree(entry.title) : "",
      ].join("\n"),
    ),
  }));
  return requirements.map((requirement, index) => {
    const wanted = [...words(requirement.text)];
    const share = (text: Set<string>) =>
      wanted.filter((word) => text.has(word)).length /
      Math.max(1, wanted.length);
    const amount =
      /\d+\s*\+?\s*(?:or more\s+)?(?:years?|yrs?)\b|\bgpa\b/i.test(
        requirement.text,
      ) || !wanted.length;
    const current = share(shown);
    if (current >= 0.5 || !wanted.length)
      return { requirement, status: "named", amount };
    const best = entries
      .map((item) => ({ entry: item.entry, share: share(item.words) }))
      .sort((a, b) => b.share - a.share)[0];
    if (best && best.share >= 0.5 && best.share > current)
      return { requirement, status: "available", entry: best.entry, amount };
    const entry = closest[index];
    return entry
      ? { requirement, status: "related", entry, amount }
      : { requirement, status: "missing", amount };
  });
}
