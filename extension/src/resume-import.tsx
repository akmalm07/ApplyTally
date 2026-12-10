import { useLayoutEffect, useRef, useState } from "react";
import {
  kinds,
  type Contact,
  type Evidence,
  type OriginalResume,
  type ResumeSuggestions,
} from "./contracts.js";
import type { ProfileServices } from "./profile-services.js";
import { useActivity } from "./ui.js";

export type ContactField = keyof Contact;
export const contactLabels: Record<ContactField, string> = {
  name: "Full name",
  email: "Email",
  phone: "Phone",
  location: "City",
  github: "GitHub",
  linkedin: "LinkedIn URL",
  website: "Portfolio",
};
const maxFiles = 6;
const maxFileBytes = 1024 * 1024;

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

/** Reads one résumé file, or pasted text, as it will be stored and sent. */
async function readResume(file: File): Promise<OriginalResume> {
  const format = /\.pdf$/i.test(file.name)
    ? "pdf"
    : /\.docx$/i.test(file.name)
      ? "docx"
      : /\.txt$/i.test(file.name)
        ? "text"
        : undefined;
  if (!format)
    throw new Error(`${file.name}: choose PDF, Word (.docx) or text files.`);
  if (file.size === 0 || file.size > maxFileBytes)
    throw new Error(`${file.name}: choose a file under 1 MB.`);
  if (format === "text") {
    const text = await file.text();
    if (new TextEncoder().encode(text).length > 28000)
      throw new Error(`${file.name}: the text is over 28 KB.`);
    return { name: file.name, data: text, format };
  }
  return {
    name: file.name,
    data: base64(new Uint8Array(await file.arrayBuffer())),
    format,
  };
}

export type Choice = { id: string; label: string; value: string } & (
  | { field: ContactField; evidence?: never; from?: never }
  | { evidence: Evidence; field?: never; from: string[] }
);

/** One résumé read and its own entries, kept to save it in the library. */
interface ReadResume {
  original: OriginalResume;
  evidence: Evidence[];
}

const entryKey = (item: Evidence) =>
  [item.kind, item.title, item.organization]
    .map((part) => part.trim().toLowerCase().replace(/\s+/g, " "))
    .join("\u0000");

/**
 * Combines what several résumés say into one list. The same role named in
 * two résumés becomes one entry, keeping the fuller description and noting
 * every résumé it came from.
 */
export function combineSuggestions(
  results: { name: string; suggestions: ResumeSuggestions }[],
  contact: Contact,
): Choice[] {
  const choices: Choice[] = [];
  for (const field of Object.keys(contactLabels) as ContactField[]) {
    if (contact[field].trim()) continue;
    const value = results
      .map(({ suggestions }) => suggestions[field]?.trim() ?? "")
      .find(Boolean);
    if (value)
      choices.push({ id: field, field, label: contactLabels[field], value });
  }
  const merged = new Map<string, { evidence: Evidence; from: string[] }>();
  for (const { name, suggestions } of results) {
    for (const evidence of suggestions.evidence) {
      const key = entryKey(evidence);
      const known = merged.get(key);
      if (!known) merged.set(key, { evidence, from: [name] });
      else {
        if (!known.from.includes(name)) known.from.push(name);
        if (evidence.detail.length > known.evidence.detail.length)
          known.evidence = {
            ...evidence,
            dates: evidence.dates || known.evidence.dates,
            url: evidence.url || known.evidence.url,
          };
      }
    }
  }
  for (const { evidence, from } of merged.values()) {
    choices.push({
      id: `evidence-${choices.length}`,
      evidence,
      from,
      label: evidence.title,
      value: [
        kinds[evidence.kind],
        evidence.organization,
        evidence.dates,
        evidence.detail.split("\n")[0],
      ]
        .filter(Boolean)
        .join(" · "),
    });
  }
  return choices;
}

export function ResumeImport({
  contact,
  openRequest,
  apply,
  savedVersion,
  services,
}: {
  services: ProfileServices;
  contact: Contact;
  openRequest?: object;
  apply: (values: Partial<Contact>, evidence: Evidence[]) => void;
  savedVersion: () => Promise<void>;
}) {
  const { perform, status } = useActivity();
  const details = useRef<HTMLDetailsElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [review, setReview] = useState<{
    choices: Choice[];
    read: ReadResume[];
  }>();

  useLayoutEffect(() => {
    if (openRequest && details.current) {
      details.current.open = true;
      details.current.scrollIntoView({ block: "start" });
      file.current?.focus();
    }
  }, [openRequest]);

  function extract() {
    void perform("Reading your résumés…", async () => {
      const files = Array.from(file.current?.files ?? []);
      const pasted = text.current?.value.trim() ?? "";
      if (files.length > maxFiles)
        throw new Error(`Choose up to ${maxFiles} résumés at a time.`);
      const originals = await Promise.all(files.map(readResume));
      if (pasted) {
        if (
          pasted.length < 30 ||
          new TextEncoder().encode(pasted).length > 28000
        )
          throw new Error("Paste readable résumé text under 28 KB.");
        originals.push({
          name: "Pasted résumé",
          data: pasted,
          format: "text",
        });
      }
      if (!originals.length)
        throw new Error("Choose résumé files or paste your résumé first.");
      const read: ReadResume[] = [];
      const results: { name: string; suggestions: ResumeSuggestions }[] = [];
      const failed: string[] = [];
      // One at a time keeps each request small and each résumé's facts
      // checked against its own text.
      for (const [index, original] of originals.entries()) {
        status(
          originals.length > 1
            ? `Reading résumé ${index + 1} of ${originals.length}…`
            : "Reading your résumé…",
        );
        try {
          const suggestions = await services.resumeSuggestions(
            original.format === "text"
              ? { text: original.data.trim() }
              : { document: original.data },
          );
          read.push({ original, evidence: suggestions.evidence });
          results.push({ name: original.name, suggestions });
        } catch (error) {
          if (originals.length === 1) throw error;
          failed.push(
            `${original.name}: ${error instanceof Error ? error.message : "could not be read"}`,
          );
        }
      }
      if (!results.length) throw new Error(failed.join(" "));
      if (text.current) text.current.value = "";
      if (file.current) file.current.value = "";
      setReview({ choices: combineSuggestions(results, contact), read });
      status(
        failed.length
          ? `Some résumés could not be read. ${failed.join(" ")}`
          : undefined,
        failed.length > 0,
      );
    });
  }

  return (
    <details className="resume-import" id="resume-import" ref={details}>
      <summary>Import your résumés</summary>
      <div id="resume-inputs" className="fields" hidden={!!review}>
        <p className="fine">
          Add every résumé you have: PDF, Word or text, up to six at once.
          ApplyTally reads each one, combines what they say into one list for
          you to check, and keeps the files in your résumé library. Résumé text
          is sent to OpenAI to find the details.
        </p>
        <label>
          Résumé files
          <input
            id="resume-file"
            type="file"
            multiple
            accept=".pdf,.docx,.txt,application/pdf"
            ref={file}
          />
        </label>
        <label>
          Or paste a résumé
          <textarea
            id="resume-text"
            maxLength={28000}
            rows={3}
            placeholder="Paste résumé text"
            ref={text}
          />
        </label>
        <div className="actions">
          <button
            type="button"
            className="primary"
            id="resume-extract"
            onClick={extract}
          >
            Read résumés
          </button>
        </div>
      </div>
      <div id="resume-suggestions">
        {review && (
          <Suggestions
            choices={review.choices}
            contact={contact}
            apply={apply}
            done={() => {
              if (details.current) details.current.open = false;
              setReview(undefined);
            }}
            discard={() => {
              setReview(undefined);
              status();
            }}
            keep={
              review.read.some(({ evidence }) => evidence.length)
                ? async () => {
                    for (const { original, evidence } of review.read) {
                      if (!evidence.length) continue;
                      await services.saveResume(
                        original.name
                          .replace(/\.[^.]+$/, "")
                          .slice(0, 80)
                          .trim() || "Imported résumé",
                        evidence,
                        original,
                      );
                    }
                    await savedVersion();
                  }
                : undefined
            }
            keepLabel={
              review.read.length > 1
                ? `Keep these ${review.read.length} résumés in my library`
                : "Keep this résumé in my library"
            }
          />
        )}
      </div>
    </details>
  );
}

/** Lets the applicant choose which found details join their profile. */
export function Suggestions({
  choices,
  contact,
  apply,
  done,
  discard,
  keep,
  keepLabel,
}: {
  choices: Choice[];
  contact: Contact;
  apply: (values: Partial<Contact>, evidence: Evidence[]) => void;
  done: () => void;
  discard: () => void;
  /** Saves the source documents, when the applicant asks to. */
  keep?: () => Promise<void>;
  keepLabel?: string;
}) {
  const { perform, status } = useActivity();
  const [selected, setSelected] = useState(
    () => new Set(choices.map(({ id }) => id)),
  );
  const [keepFiles, setKeepFiles] = useState(true);
  const evidence = choices.flatMap((choice) =>
    choice.evidence && selected.has(choice.id) ? [choice.evidence] : [],
  );
  function add() {
    void perform("Adding to your profile…", async () => {
      const values: Partial<Contact> = {};
      for (const { field, id, value } of choices) {
        if (field && selected.has(id) && !contact[field].trim())
          values[field] = value;
      }
      if (!Object.keys(values).length && !evidence.length)
        throw new Error("Select at least one detail to add.");
      apply(values, evidence);
      let kept = "";
      if (keep && keepFiles) {
        try {
          await keep();
          kept = " Your résumés are in your library.";
        } catch (error) {
          kept = ` ${error instanceof Error ? error.message : "The résumés could not be kept."}`;
        }
      }
      done();
      status(
        `Added ${evidence.length} ${evidence.length === 1 ? "entry" : "entries"} to your draft.${kept} Review and save your profile when ready.`,
      );
    });
  }

  return (
    <>
      <p className="fine">
        {choices.length
          ? "Everything found, combined. Uncheck anything that is wrong; you can edit entries after adding them."
          : "No new profile details were found. Try a different file or add entries yourself."}
      </p>
      <div className="resume-choices">
        {choices.map(({ id, label, value, from }) => (
          <label key={id} className="review-evidence">
            <input
              type="checkbox"
              checked={selected.has(id)}
              onChange={(event) => {
                const next = new Set(selected);
                if (event.currentTarget.checked) next.add(id);
                else next.delete(id);
                setSelected(next);
              }}
            />
            <span>
              <strong>{label}</strong>
              <span className="fine">{value}</span>
              {from && from.length > 1 && (
                <span className="fine from">In {from.join(", ")}</span>
              )}
            </span>
          </label>
        ))}
      </div>
      {keep && (
        <label className="keep-files">
          <input
            type="checkbox"
            checked={keepFiles}
            onChange={(event) => setKeepFiles(event.currentTarget.checked)}
          />
          {keepLabel}
        </label>
      )}
      <div className="actions">
        {choices.length > 0 && (
          <button type="button" className="primary" onClick={add}>
            Add selected to profile
          </button>
        )}
        <button type="button" className="quiet" onClick={discard}>
          Discard
        </button>
      </div>
    </>
  );
}
