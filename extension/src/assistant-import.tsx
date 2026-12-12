import { useRef, useState } from "react";
import type {
  Contact,
  Evidence,
  Kind,
  ResumeSuggestions,
} from "./contracts.js";
import { maxProfileEntries } from "./profile-rules.js";
import {
  combineSuggestions,
  Suggestions,
  type Choice,
} from "./resume-import.js";
import { useActivity } from "./ui.js";
import { classYears, writeEducation } from "./education.js";

/** The prompt the applicant gives their own AI assistant. */
export const assistantPrompt = `I'm filling in my profile for ApplyTally, a job application assistant. Using what you know about me from our conversations, and anything I paste below this message, fill in the JSON template at the end.

Rules:
- Only include facts that are true and that I have told you or that appear in what I paste. Don't guess, embellish, or add numbers or results I haven't given you. Leave a field as "" or [] when you don't know it.
- Include every job, internship, project, degree, certification, and volunteer or leadership role you know of.
- In "details", put one specific fact per line: what I built or did, how, with what tools, and any result I mentioned.
- Use "experience" for jobs, internships, volunteering and leadership; "project" for things I built; "certification" for certificates.
- Put every school in "education", not in "entries": my college or university, and my high school. "graduation" is the month and year, like "Jun 2029"; "stillStudying" is true if I haven't graduated yet. "currentYear" is one of Freshman, Sophomore, Junior, Senior or Graduate student. Write "gpa" as I gave it, like "3.7/4.0". List one course per item in "coursework" and one honor or award per item in "honors" (dean's list, scholarships, competition results).
- Reply with only the filled-in JSON in one code block.

\`\`\`json
{
  "applytally": 1,
  "contact": { "name": "", "email": "", "phone": "", "city": "", "github": "", "linkedin": "", "website": "" },
  "education": [
    { "level": "college", "school": "", "degree": "", "city": "", "graduation": "", "stillStudying": true, "currentYear": "", "gpa": "", "coursework": [""], "honors": [""] },
    { "level": "high school", "school": "", "city": "", "graduation": "", "stillStudying": false, "gpa": "", "honors": [""] }
  ],
  "entries": [
    { "kind": "experience", "title": "", "organization": "", "location": "", "dates": "", "url": "", "technologies": "", "details": [""] }
  ],
  "skills": [ { "group": "Languages", "items": [""] } ]
}
\`\`\``;

const kindsAllowed = new Set<Kind>([
  "experience",
  "education",
  "project",
  "certification",
]);
const encoder = new TextEncoder();

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const cleaned = value.replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim();
  return encoder.encode(cleaned).length <= max ? cleaned : "";
}

/** Accepts github.com/x or https://… and returns an HTTPS address. */
function link(value: unknown): string {
  let raw = text(value, 400);
  if (!raw || /\s|@/.test(raw)) return "";
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  const url = URL.parse(raw.replace(/^http:/i, "https:"));
  return url && url.hostname.includes(".") && !url.username && !url.password
    ? url.href
    : "";
}

function id(...parts: string[]): string {
  // FNV-1a over the entry's identity, so pasting the same reply twice
  // offers the same entries.
  let hash = 0x811c9dc5;
  for (const char of parts.join("\u0000").toLowerCase()) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `ai-${parts[0]}-${hash.toString(16)}`;
}

/**
 * Reads an assistant's reply. The reply is untrusted: only the template's
 * fields are read, every value is bounded, and nothing is followed as an
 * instruction.
 */
export function parseAssistantReply(reply: string): ResumeSuggestions {
  if (reply.length > 120000) throw new Error("That reply is too long.");
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(reply.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new Error(
      "Paste the assistant's whole reply, including the JSON code block.",
    );
  }
  if (start < 0 || !data || typeof data !== "object")
    throw new Error(
      "Paste the assistant's whole reply, including the JSON code block.",
    );
  const contact = (data.contact ?? {}) as Record<string, unknown>;
  const evidence: Evidence[] = [];
  const seen = new Set<string>();
  const add = (item: Evidence) => {
    if (
      !item.title ||
      seen.has(item.id) ||
      evidence.length >= maxProfileEntries
    )
      return;
    seen.add(item.id);
    evidence.push(item);
  };
  for (const raw of Array.isArray(data.entries) ? data.entries : []) {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const kind = entry.kind as Kind;
    if (!kindsAllowed.has(kind)) continue;
    const title = text(entry.title, 250);
    const organization = text(entry.organization, 250);
    const dates = text(entry.dates, 180);
    const place = text(entry.location, 100);
    const lines = [
      ...(place ? [`Location: ${place}`] : []),
      ...(text(entry.technologies, 400)
        ? [`Technologies: ${text(entry.technologies, 400)}`]
        : []),
      ...(Array.isArray(entry.details) ? entry.details : [])
        .slice(0, 12)
        .map((line) => text(line, 600).replace(/^[•\-*·]\s*/, ""))
        .filter(Boolean),
    ];
    let detail = "";
    for (const line of lines) {
      const next = detail ? `${detail}\n${line}` : line;
      if (encoder.encode(next).length > 2000) break;
      detail = next;
    }
    add({
      id: id(kind, title, organization, dates),
      kind,
      source: "assistant",
      title,
      organization,
      dates,
      detail,
      url: link(entry.url),
    });
  }
  for (const raw of Array.isArray(data.education) ? data.education : []) {
    const school = (raw ?? {}) as Record<string, unknown>;
    const list = (value: unknown, max: number) =>
      (Array.isArray(value) ? value : [])
        .slice(0, 16)
        .map((item) => text(item, max).replaceAll("\n", " "))
        .filter(Boolean);
    const name = text(school.school, 250);
    if (!name) continue;
    const level = /high/i.test(text(school.level, 40))
      ? "high school"
      : "college";
    const year = classYears.find(
      (option) =>
        option.toLowerCase() === text(school.currentYear, 40).toLowerCase(),
    );
    const graduation = text(school.graduation, 60);
    const entry = writeEducation({
      level,
      school: name,
      degree: level === "college" ? text(school.degree, 250) : "",
      location: text(school.city ?? school.location, 100),
      graduation: /\b(19|20)\d\d\b/.test(graduation) ? graduation : "",
      expected: school.stillStudying === true,
      year:
        level === "college" && school.stillStudying === true
          ? (year ?? "")
          : "",
      gpa: text(school.gpa, 30),
      coursework: list(school.coursework, 80).join(", "),
      honors: list(school.honors, 160).join("\n"),
      notes: "",
    });
    if (encoder.encode(entry.detail).length > 2000) continue;
    add({
      ...entry,
      id: id("education", entry.title, entry.organization),
      source: "assistant",
    });
  }
  for (const raw of Array.isArray(data.skills) ? data.skills : []) {
    const group = (raw ?? {}) as Record<string, unknown>;
    const items = (Array.isArray(group.items) ? group.items : [])
      .map((item) => text(item, 80))
      .filter(Boolean);
    if (!items.length) continue;
    const title = text(group.group, 120) || "Skills";
    add({
      id: id("skill", title),
      kind: "skill",
      source: "assistant",
      title,
      organization: "",
      dates: "",
      detail: items.join(", ").slice(0, 1900),
      url: "",
    });
  }
  const email = text(contact.email, 200);
  return {
    name: text(contact.name, 120),
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "",
    phone: text(contact.phone, 55),
    location: text(contact.city ?? contact.location, 100),
    github: /github\.com/i.test(link(contact.github))
      ? link(contact.github)
      : "",
    linkedin: /linkedin\.com/i.test(link(contact.linkedin))
      ? link(contact.linkedin)
      : "",
    website: link(contact.website),
    evidence,
  };
}

export function AssistantImport({
  contact,
  apply,
}: {
  contact: Contact;
  apply: (values: Partial<Contact>, evidence: Evidence[]) => void;
}) {
  const { perform, status } = useActivity();
  const details = useRef<HTMLDetailsElement>(null);
  const reply = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState(false);
  const [choices, setChoices] = useState<Choice[]>();

  function copy() {
    void perform("Copying the prompt…", async () => {
      await navigator.clipboard.writeText(assistantPrompt);
      setCopied(true);
      status(
        "Prompt copied. Paste it into ChatGPT, Claude or Gemini, then paste the reply here.",
      );
    });
  }

  function read() {
    try {
      const suggestions = parseAssistantReply(reply.current?.value ?? "");
      const found = combineSuggestions(
        [{ name: "AI assistant", suggestions }],
        contact,
      );
      if (!found.length)
        throw new Error(
          "The reply had no details to add. Ask the assistant to fill in the template.",
        );
      if (reply.current) reply.current.value = "";
      setChoices(found);
      status();
    } catch (error) {
      status(
        error instanceof Error ? error.message : "Could not read the reply.",
        true,
      );
    }
  }

  return (
    <details className="resume-import" id="assistant-import" ref={details}>
      <summary>Ask your AI assistant about you</summary>
      {choices ? (
        <Suggestions
          choices={choices}
          contact={contact}
          apply={apply}
          done={() => {
            if (details.current) details.current.open = false;
            setChoices(undefined);
          }}
          discard={() => setChoices(undefined)}
        />
      ) : (
        <div className="fields">
          <ol className="assistant-steps fine">
            <li>Copy the prompt and paste it into the AI assistant you use.</li>
            <li>
              If it doesn’t know you well yet, paste your résumé, LinkedIn About
              section or notes after the prompt.
            </li>
            <li>Paste its whole reply below and review what it found.</li>
          </ol>
          <details className="prompt-preview">
            <summary>Show the prompt</summary>
            <pre>{assistantPrompt}</pre>
          </details>
          <div className="actions">
            <button
              type="button"
              id="copy-assistant-prompt"
              className="secondary compact"
              onClick={copy}
            >
              {copied ? "Copy again" : "Copy prompt"}
            </button>
          </div>
          <label>
            Assistant’s reply
            <textarea
              id="assistant-reply"
              rows={4}
              maxLength={120000}
              placeholder="Paste the reply with the JSON code block"
              ref={reply}
            />
          </label>
          <div className="actions">
            <button
              type="button"
              id="read-assistant-reply"
              className="primary"
              onClick={read}
            >
              Read reply
            </button>
          </div>
          <p className="fine">
            The reply is read in this browser. Nothing is sent until you save
            your profile.
          </p>
        </div>
      )}
    </details>
  );
}
