import type { Evidence } from "./contracts.js";

/**
 * Education entries keep their details as labelled lines in the entry's
 * detail ("GPA: 3.7/4.0"), so they are indexed and matched like any entry.
 * The server reads the same labels (backend/education.go) and turns them into
 * facts for the models, such as the class year and summers left.
 */
export interface EducationFields {
  level: "college" | "high school";
  school: string;
  degree: string;
  location: string;
  /** Month and year, such as "Jun 2029". */
  graduation: string;
  /** Still studying, so the graduation date is expected. */
  expected: boolean;
  year: string;
  gpa: string;
  /** Comma-separated courses. */
  coursework: string;
  /** One honor or award per line. */
  honors: string;
  /** Anything else, one line each. */
  notes: string;
}

export const classYears = [
  "Freshman",
  "Sophomore",
  "Junior",
  "Senior",
  "Graduate student",
] as const;

const labels: Record<string, keyof EducationFields> = {
  level: "level",
  location: "location",
  year: "year",
  "class year": "year",
  "current year": "year",
  gpa: "gpa",
  "relevant coursework": "coursework",
  coursework: "coursework",
  honors: "honors",
  awards: "honors",
  "honors and awards": "honors",
  "honors & awards": "honors",
};

const highSchool =
  /\b(high school|secondary school|diploma|ged|a-levels?|baccalaureate)\b/i;
const college =
  /\b(college|university|bachelor|b\.?s\.?|b\.?a\.?|master|associate)\b/i;

export function isHighSchool(item: Evidence): boolean {
  return readEducation(item).level === "high school";
}

export function readEducation(item: Evidence): EducationFields {
  const fields: EducationFields = {
    level: "college",
    school: item.organization,
    degree: item.title,
    location: "",
    graduation: item.dates.replace(/^\s*expected\s+/i, "").trim(),
    expected: /\bexpected\b/i.test(item.dates),
    year: "",
    gpa: "",
    coursework: "",
    honors: "",
    notes: "",
  };
  const notes: string[] = [];
  let levelStated = false;
  for (const raw of item.detail.split("\n")) {
    const line = raw.replace(/^[\s•\-*·]+/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    const key =
      colon > 0 ? labels[line.slice(0, colon).trim().toLowerCase()] : undefined;
    const value = colon > 0 ? line.slice(colon + 1).trim() : "";
    if (!key || !value) {
      notes.push(line);
      continue;
    }
    if (key === "level") {
      levelStated = true;
      fields.level = highSchool.test(value) ? "high school" : "college";
    } else if (key === "honors") {
      fields.honors = value
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)
        .join("\n");
    } else {
      fields[key] = value as never;
    }
  }
  if (
    !levelStated &&
    highSchool.test(`${item.title} ${item.organization}`) &&
    !college.test(`${item.title} ${item.organization}`)
  )
    fields.level = "high school";
  fields.notes = notes.join("\n");
  return fields;
}

/** Writes the fields back as an education entry. */
export function writeEducation(
  fields: EducationFields,
  base?: Evidence,
): Evidence {
  const honors = fields.honors
    .split("\n")
    .map((line) => line.replaceAll(";", ",").trim())
    .filter(Boolean);
  const lines = [
    fields.level === "high school" ? "Level: High school" : "",
    fields.location.trim() ? `Location: ${fields.location.trim()}` : "",
    fields.year.trim() ? `Year: ${fields.year.trim()}` : "",
    fields.gpa.trim() ? `GPA: ${fields.gpa.trim()}` : "",
    fields.coursework.trim()
      ? `Relevant coursework: ${fields.coursework
          .split(/[,\n]/)
          .map((course) => course.trim())
          .filter(Boolean)
          .join(", ")}`
      : "",
    honors.length ? `Honors: ${honors.join("; ")}` : "",
    ...fields.notes.split("\n").map((line) => line.trim()),
  ].filter(Boolean);
  const graduation = fields.graduation.trim();
  return {
    id: base?.id ?? crypto.randomUUID(),
    source: base?.source ?? "manual",
    url: base?.url ?? "",
    kind: "education",
    title:
      fields.degree.trim() ||
      (fields.level === "high school" ? "High School Diploma" : ""),
    organization: fields.school.trim(),
    dates:
      graduation && fields.expected ? `Expected ${graduation}` : graduation,
    detail: lines.join("\n"),
  };
}
