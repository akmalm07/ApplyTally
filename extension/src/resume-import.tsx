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

type IdentityField = "name" | "email";
const identityLabels = { name: "Full name", email: "Email" } as const;

async function readInput(value: string, file?: File): Promise<OriginalResume> {
  const text = value.trim();
  if (file && text)
    throw new Error("Choose either pasted text or a résumé file.");
  if (file && /\.docx$/i.test(file.name)) {
    if (file.size === 0 || file.size > 1024 * 1024)
      throw new Error("Choose a Word document under 1 MB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return { name: file.name, data: btoa(binary), format: "docx" };
  }
  if (file && (!/\.txt$/i.test(file.name) || file.size > 28000)) {
    throw new Error("Choose a Word or plain text résumé.");
  }
  value = file ? await file.text() : value;
  if (
    value.trim().length < 30 ||
    new TextEncoder().encode(value).length > 28000
  ) {
    throw new Error("Paste or choose readable résumé text under 28 KB.");
  }
  return {
    name: file?.name ?? "ApplyTally-imported-resume.txt",
    data: value,
    format: "text",
  };
}

type Choice = { id: string; label: string; value: string } & (
  | { field: IdentityField; evidence?: never }
  | { evidence: Evidence; field?: never }
);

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
  apply: (
    values: Partial<Pick<Contact, IdentityField>>,
    evidence: Evidence[],
  ) => void;
  savedVersion: () => Promise<void>;
}) {
  const { perform, status } = useActivity();
  const details = useRef<HTMLDetailsElement>(null);
  const text = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const focusText = useRef(false);
  const [review, setReview] = useState<{
    choices: Choice[];
    original: OriginalResume;
  }>();

  useLayoutEffect(() => {
    if (openRequest && details.current) {
      details.current.open = true;
      details.current.scrollIntoView({ block: "start" });
      text.current?.focus();
    }
  }, [openRequest]);
  useLayoutEffect(() => {
    if (!review && focusText.current) {
      focusText.current = false;
      text.current?.focus();
    }
  }, [review]);

  function extract() {
    void perform("Reading your résumé…", async () => {
      const original = await readInput(
        text.current?.value ?? "",
        file.current?.files?.[0],
      );
      const suggestions: ResumeSuggestions = await services.resumeSuggestions(
        original.format === "docx"
          ? { document: original.data }
          : { text: original.data.trim() },
      );
      const choices: Choice[] = [];
      for (const field of ["name", "email"] as const) {
        const value = suggestions[field];
        if (value && !contact[field].trim())
          choices.push({
            id: field,
            field,
            label: identityLabels[field],
            value,
          });
      }
      for (const evidence of suggestions.evidence) {
        choices.push({
          id: `evidence-${choices.length}`,
          evidence,
          label: evidence.title,
          value: [
            kinds[evidence.kind],
            evidence.organization,
            evidence.dates,
            evidence.detail,
          ]
            .filter(Boolean)
            .join(" · "),
        });
      }
      if (text.current) text.current.value = "";
      if (file.current) file.current.value = "";
      setReview({ choices, original });
      status();
    });
  }

  function reset() {
    if (details.current) details.current.open = false;
    setReview(undefined);
  }

  return (
    <details className="resume-import" id="resume-import" ref={details}>
      <summary>AI résumé autofill</summary>
      <div id="resume-inputs" className="fields" hidden={!!review}>
        <p className="fine">
          Send résumé text to OpenAI to suggest contact details, experience, and
          skills for your review.
        </p>
        <label>
          Résumé text
          <textarea
            id="resume-text"
            maxLength={28000}
            rows={4}
            placeholder="Paste your existing résumé"
            ref={text}
          />
        </label>
        <label>
          Or choose a Word or text file
          <input id="resume-file" type="file" accept=".docx,.txt" ref={file} />
        </label>
        <div className="actions">
          <button
            type="button"
            className="primary"
            id="resume-extract"
            onClick={extract}
          >
            Find profile details
          </button>
        </div>
      </div>
      <div id="resume-suggestions">
        {review && (
          <Suggestions
            {...review}
            contact={contact}
            apply={apply}
            reset={reset}
            discard={() => {
              focusText.current = true;
              setReview(undefined);
              status();
            }}
            savedVersion={savedVersion}
            services={services}
          />
        )}
      </div>
    </details>
  );
}

function Suggestions({
  choices,
  original,
  contact,
  apply,
  reset,
  discard,
  savedVersion,
  services,
}: {
  services: ProfileServices;
  choices: Choice[];
  original: OriginalResume;
  contact: Contact;
  apply: (
    values: Partial<Pick<Contact, IdentityField>>,
    evidence: Evidence[],
  ) => void;
  reset: () => void;
  discard: () => void;
  savedVersion: () => Promise<void>;
}) {
  const { perform, status } = useActivity();
  const [selected, setSelected] = useState(
    () => new Set(choices.map(({ id }) => id)),
  );
  const name = useRef<HTMLInputElement>(null);
  const evidence = choices.flatMap((choice) =>
    choice.evidence && selected.has(choice.id) ? [choice.evidence] : [],
  );
  function add() {
    try {
      const values: Partial<Pick<Contact, IdentityField>> = {};
      for (const { field, id, value } of choices) {
        if (field && selected.has(id) && !contact[field].trim())
          values[field] = value;
      }
      if (!Object.keys(values).length && !evidence.length) {
        status("Select at least one detail to add.", true);
        return;
      }
      apply(values, evidence);
      reset();
      status("Added to your draft. Review and save your profile when ready.");
    } catch (error) {
      status(
        error instanceof Error
          ? error.message
          : "Could not add résumé suggestions.",
        true,
      );
    }
  }

  function save() {
    void perform("Saving résumé version…", async () => {
      await services.saveResume(name.current?.value ?? "", evidence, original);
      reset();
      await savedVersion();
      status("Résumé version saved in your library.");
    });
  }

  return (
    <>
      <p className="fine">
        {choices.length
          ? "Choose what to add to your draft. You can edit entries before saving."
          : "No new profile details were found. Try a different résumé or add entries manually."}
      </p>
      <div className="resume-choices">
        {choices.map(({ id, label, value }) => (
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
            </span>
          </label>
        ))}
      </div>
      <div className="actions">
        {choices.length > 0 && (
          <button type="button" className="primary" onClick={add}>
            Add selected to draft
          </button>
        )}
        <button type="button" className="quiet" onClick={discard}>
          Discard suggestions
        </button>
      </div>
      {choices.some(({ evidence }) => evidence) && (
        <div className="section fields">
          <label>
            Résumé version name
            <input
              maxLength={80}
              ref={name}
              defaultValue={
                original.name === "ApplyTally-imported-resume.txt"
                  ? ""
                  : original.name.replace(/\.[^.]+$/, "").slice(0, 80)
              }
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                save();
              }}
            />
          </label>
          <button type="button" className="secondary" onClick={save}>
            Save as résumé version
          </button>
        </div>
      )}
    </>
  );
}
