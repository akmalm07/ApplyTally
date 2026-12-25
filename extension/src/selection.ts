import type { Evidence } from "./contracts.js";

const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const seasons: Record<string, number> = {
  spr: 4,
  sum: 7,
  fal: 11,
  aut: 11,
  win: 11,
};
const token =
  /\b(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|spring|summer|fall|autumn|winter)[a-z]*\.?\s+((?:19|20)\d\d)|(\d{1,2})\/((?:19|20)\d\d)|((?:19|20)\d\d))\b/gi;

/** Start and end in months, as the server reads them (backend/experience.go). */
function period(dates: string): { start: number; end: number } | undefined {
  const found = [...dates.matchAll(token)].map((match) => {
    const [, name, namedYear, number, numberedYear, year] = match;
    if (name) {
      const key = name.slice(0, 3).toLowerCase();
      const month = months.indexOf(key);
      return Number(namedYear) * 12 + (month < 0 ? (seasons[key] ?? 0) : month);
    }
    if (number) {
      const month = Number(number);
      return (
        Number(numberedYear) * 12 + (month >= 1 && month <= 12 ? month - 1 : 0)
      );
    }
    return Number(year) * 12;
  });
  const start = found[0];
  const last = found[found.length - 1];
  if (start === undefined || last === undefined) return;
  const ongoing = /\b(present|current|now|today)\s*$/i.test(dates.trim());
  return { start, end: ongoing ? Infinity : last };
}

/** Orders roles as the résumé prints them: current first, undated last. */
export function newestFirst<T extends { dates: string }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => {
    const left = period(a.dates);
    const right = period(b.dates);
    if (!left || !right) return Number(!left) - Number(!right);
    if (left.end !== right.end) return right.end > left.end ? 1 : -1;
    return right.start - left.start;
  });
}

const starting = 5;

/**
 * The entries selected at first: the ones that match the job best. When few
 * match, recent work, skills and projects fill the rest, so a résumé is never
 * just a degree because the job was worded differently.
 */
export function startingSelection(
  ranks: string[],
  evidence: Evidence[],
): string[] {
  const picked = ranks.slice(0, starting);
  const chosen = new Set(picked);
  const rest = (kind: Evidence["kind"]) =>
    evidence.filter((item) => item.kind === kind && !chosen.has(item.id));
  const roles = evidence.filter(
    (item) => item.kind === "experience" && chosen.has(item.id),
  ).length;
  // Two roles come first, even when other entries took all five places.
  for (const item of newestFirst(rest("experience")).slice(
    0,
    Math.max(0, 2 - roles),
  ))
    chosen.add(item.id);
  for (const item of [
    ...rest("skill"),
    ...rest("certification"),
    ...rest("project"),
    ...newestFirst(rest("experience")),
  ]) {
    if (chosen.size >= starting) break;
    chosen.add(item.id);
  }
  return [...chosen];
}

/** Clubs and volunteering, shown under Leadership & activities. */
export const activity =
  /\b(club|society|association|chapter|council|volunteer(ing)?|student government|fraternity|sorority|mentor(ing)?)\b/i;
