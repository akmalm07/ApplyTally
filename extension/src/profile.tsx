import {
  kinds,
  noEligibility,
  type Answer,
  type Contact,
  type Eligibility,
  type Evidence,
  type Kind,
  type Profile,
  type ProfileDraft,
} from "./contracts.js";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useActivity } from "./ui.js";
import { ResumeImport } from "./resume-import.js";
import { cleanContact, githubHandle, httpsLink } from "./profile-rules.js";
import { readLinkedInFile, type ProfileServices } from "./profile-services.js";

const sourceLabels = {
  manual: "Manual",
  github: "GitHub",
  linkedin: "LinkedIn",
  resume: "Résumé import",
} as const;
const maxEntries = 60;
const emptyContact: Contact = {
  name: "",
  email: "",
  phone: "",
  location: "",
  github: "",
  linkedin: "",
  website: "",
};

export function ProfileView({
  profile,
  draft,
  suggestedEmail,
  focusRequest,
  services,
  savedVersion,
}: {
  /** The saved profile; only its contact details and entries are shown. */
  profile?: Pick<Profile, "contact" | "evidence" | "eligibility">;
  draft?: ProfileDraft;
  suggestedEmail?: string;
  focusRequest?: { target: "title" | "resume" };
  services: ProfileServices;
  savedVersion: () => Promise<void>;
}) {
  const { perform, status } = useActivity();
  const [contact, setContact] = useState({
    ...emptyContact,
    ...(draft ?? profile)?.contact,
  });
  const [evidence, setEvidence] = useState([
    ...((draft ?? profile)?.evidence ?? []),
  ]);
  const [eligibility, setEligibility] = useState<Eligibility>({
    ...noEligibility,
    ...(draft ?? profile)?.eligibility,
  });
  const [editor, setEditor] = useState<{
    item?: Evidence;
    kind: Kind;
    opener: HTMLElement;
    id: number;
  }>();
  const editorID = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const addOther = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (suggestedEmail) {
      setContact((current) =>
        current.email.trim() ? current : { ...current, email: suggestedEmail },
      );
    }
  }, [suggestedEmail]);
  useLayoutEffect(() => {
    if (focusRequest?.target === "title") {
      window.scrollTo(0, 0);
      heading.current?.focus();
    }
  }, [focusRequest]);

  function saveDraft(
    nextContact: Contact,
    nextEvidence: Evidence[],
    nextEligibility = eligibility,
  ) {
    const profileDraft: ProfileDraft = {
      contact: nextContact,
      evidence: nextEvidence,
      eligibility: nextEligibility,
    };
    void services.keepDraft(profileDraft).catch(() => {
      status(
        "The profile draft could not be kept when the popup closes.",
        true,
      );
    });
  }

  function update(nextContact: Contact, nextEvidence: Evidence[]) {
    setContact(nextContact);
    setEvidence(nextEvidence);
    saveDraft(nextContact, nextEvidence);
  }

  function merge(imported: Evidence[]) {
    const entries = new Map(evidence.map((item) => [item.id, item]));
    // Reimport keeps the version the applicant previously reviewed and edited.
    for (const item of imported) {
      if (!entries.has(item.id)) entries.set(item.id, item);
    }
    if (entries.size > maxEntries)
      throw new Error(
        "Your profile can hold 60 entries. Remove entries before importing again.",
      );
    return [...entries.values()];
  }

  function importGitHub() {
    void perform("Importing public GitHub repositories…", async () => {
      const handle = githubHandle(contact.github.trim());
      const items = await services.github(handle);
      update(
        { ...contact, github: `https://github.com/${handle}` },
        merge(items),
      );
      status(
        items.length
          ? `Imported ${items.length} GitHub projects. Review them before saving.`
          : "No eligible public repositories were found.",
      );
    });
  }

  function importLinkedIn(input: HTMLInputElement) {
    const selected = Array.from(input.files ?? []);
    input.value = "";
    if (!selected.length) return;
    void perform("Reading your LinkedIn export…", async () => {
      if (selected.length > 4)
        throw new Error("Choose up to four supported LinkedIn CSVs.");
      const items: Evidence[] = [];
      for (const file of selected)
        items.push(...(await services.linkedin(await readLinkedInFile(file))));
      update(contact, merge(items));
      status(
        items.length
          ? `Read ${items.length} LinkedIn entries. Review them before saving.`
          : "The selected files did not contain any entries.",
      );
    });
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void perform("Saving and indexing your profile…", async () => {
      if (editor)
        throw new Error("Add or cancel the open entry before saving.");
      if (!evidence.length)
        throw new Error(
          "Add at least one experience, education, skill, or project entry.",
        );
      await services.save(cleanContact(contact), evidence, eligibility);
      status("Profile saved. Open a job posting and check your fit.");
    });
  }

  function clear() {
    if (
      !window.confirm(
        "Clear this browser’s saved profile, résumé library and current job review?",
      )
    )
      return;
    void perform("Clearing your profile…", async () => {
      await services.clear();
      status("Profile cleared.");
    });
  }

  function edit(kind: Kind, opener: HTMLElement, item?: Evidence) {
    if (!item && evidence.length >= maxEntries) {
      status("Your profile already has 60 entries.", true);
      return;
    }
    setEditor({ item, kind, opener, id: ++editorID.current });
  }

  function answer(name: keyof Eligibility, value: Answer) {
    const next = { ...eligibility, [name]: value };
    setEligibility(next);
    saveDraft(contact, evidence, next);
  }

  function field(name: keyof Contact) {
    return {
      name,
      value: contact[name],
      onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
        update({ ...contact, [name]: event.currentTarget.value }, evidence),
    };
  }

  return (
    <>
      <h1 id="profile-title" tabIndex={-1} ref={heading}>
        {profile ? "Edit your profile" : "Build your profile"}
      </h1>
      <p className="intro">
        Use your experience to check job fit and tailor a résumé.
      </p>
      <form id="profile-form" onSubmit={save}>
        <ResumeImport
          contact={contact}
          openRequest={
            focusRequest?.target === "resume" ? focusRequest : undefined
          }
          apply={(values, items) =>
            update(
              {
                ...contact,
                name: contact.name.trim()
                  ? contact.name
                  : values.name || contact.name,
                email: contact.email.trim()
                  ? contact.email
                  : values.email || contact.email,
              },
              merge(items),
            )
          }
          savedVersion={savedVersion}
          services={services}
        />
        <section className="section">
          <div className="row between top-align">
            <div>
              <h2>Experience and skills</h2>
              <p className="fine" id="evidence-count">
                {evidence.length
                  ? `${evidence.length} of ${maxEntries} entries`
                  : "Add or import your first entry."}
              </p>
            </div>
          </div>
          <div className="actions manual-actions">
            <button
              type="button"
              id="add-experience"
              className="secondary compact"
              onClick={(event) => edit("experience", event.currentTarget)}
            >
              Add experience
            </button>
            <button
              type="button"
              id="add-skill"
              className="secondary compact"
              onClick={(event) => edit("skill", event.currentTarget)}
            >
              Add skill
            </button>
            <button
              type="button"
              id="add-evidence"
              className="quiet"
              ref={addOther}
              onClick={(event) => edit("education", event.currentTarget)}
            >
              Add other entry
            </button>
          </div>
          <div id="evidence-editor">
            {editor && (
              <EvidenceEditor
                key={editor.id}
                item={editor.item}
                initialKind={editor.kind}
                cancel={() => {
                  setEditor(undefined);
                  editor.opener.focus();
                }}
                save={(entry) => {
                  update(
                    contact,
                    editor.item
                      ? evidence.map((old) =>
                          old.id === entry.id ? entry : old,
                        )
                      : [...evidence, entry],
                  );
                  setEditor(undefined);
                  status();
                  (editor.item ? addOther.current : editor.opener)?.focus();
                }}
              />
            )}
          </div>
          <ul id="evidence-list" className="entries">
            {evidence.map((item) => (
              <li key={item.id} className="row between">
                <div>
                  <strong>{item.title}</strong>
                  <p className="fine">
                    {[
                      kinds[item.kind],
                      sourceLabels[item.source],
                      item.organization,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="quiet"
                    aria-label={`Edit ${item.title}`}
                    onClick={(event) =>
                      edit(item.kind, event.currentTarget, item)
                    }
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="quiet danger"
                    aria-label={`Remove ${item.title}`}
                    onClick={() => {
                      update(
                        contact,
                        evidence.filter((entry) => entry.id !== item.id),
                      );
                      setEditor(undefined);
                    }}
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
        <section className="section">
          <h2>Contact details</h2>
          <div className="fields">
            <label>
              Full name
              <input
                {...field("name")}
                autoComplete="name"
                required
                maxLength={120}
              />
            </label>
            <label>
              Email
              <input
                {...field("email")}
                type="email"
                autoComplete="email"
                required
                maxLength={200}
              />
            </label>
            <div className="split">
              <label>
                Phone
                <input
                  {...field("phone")}
                  type="tel"
                  autoComplete="tel"
                  maxLength={55}
                />
              </label>
              <label>
                City
                <input
                  {...field("location")}
                  autoComplete="address-level2"
                  maxLength={100}
                />
              </label>
            </div>
          </div>
        </section>
        <section className="section" aria-labelledby="eligibility-heading">
          <h2 id="eligibility-heading">Is a job for you?</h2>
          <p className="fine">
            ApplyTally compares these answers with each posting so you can tell
            whether a job is for you. They stay in your profile and are never
            entered into applications.
          </p>
          <div className="questions">
            <Question
              name="flexibleLocation"
              question="Are you flexible? Can you work outside your city?"
              help="For example by commuting farther or relocating. If not, ApplyTally flags on-site jobs in other cities."
              value={eligibility.flexibleLocation}
              change={answer}
            />
            <Question
              name="workAuthorization"
              question="Do you have work authorization in the country of the job?"
              help="So ApplyTally can tell you whether a job that requires existing work authorization is for you."
              value={eligibility.workAuthorization}
              change={answer}
            />
            <Question
              name="needsSponsorship"
              question="Will you need visa sponsorship to work in that country?"
              help="So ApplyTally can tell you whether a job that does not sponsor visas is for you."
              value={eligibility.needsSponsorship}
              change={answer}
            />
          </div>
        </section>
        <section className="section">
          <h2>Links and imports</h2>
          <div className="fields">
            <label>
              GitHub username or URL
              <span className="input-action">
                <input
                  {...field("github")}
                  spellCheck={false}
                  maxLength={200}
                  placeholder="octocat"
                />
                <button
                  type="button"
                  id="github-import"
                  className="secondary compact"
                  onClick={importGitHub}
                >
                  Import
                </button>
              </span>
            </label>
            <label>
              LinkedIn profile URL
              <input
                {...field("linkedin")}
                type="url"
                maxLength={300}
                placeholder="https://www.linkedin.com/in/…"
              />
            </label>
            <div className="csv-row">
              <span>
                LinkedIn export{" "}
                <a
                  href="https://www.linkedin.com/help/linkedin/answer/a1339364/down-your-account-data"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Get your CSVs
                </a>
              </span>
              <button
                type="button"
                id="linkedin-import"
                className="secondary compact"
                onClick={() => files.current?.click()}
              >
                Choose CSVs
              </button>
              <input
                id="linkedin-files"
                type="file"
                multiple
                accept=".csv,text/csv"
                aria-label="LinkedIn CSV files"
                hidden
                ref={files}
                onChange={(event) => importLinkedIn(event.currentTarget)}
              />
            </div>
            <label>
              Portfolio URL
              <input
                {...field("website")}
                type="url"
                maxLength={300}
                placeholder="https://"
              />
            </label>
          </div>
        </section>
        <p className="fine disclosure">
          Your profile stays in this browser. Saving sends evidence to OpenAI
          for indexing. Checking fit shares the job text with OpenAI and
          shortlisted evidence with Jev.
        </p>
        <div className="actions profile-actions">
          <button type="submit" className="primary">
            Save profile
          </button>
          <button
            type="button"
            id="clear-profile"
            className="quiet danger"
            hidden={!profile}
            onClick={clear}
          >
            Clear profile
          </button>
        </div>
      </form>
    </>
  );
}

function Question({
  name,
  question,
  help,
  value,
  change,
}: {
  name: keyof Eligibility;
  question: string;
  help: string;
  value: Answer;
  change: (name: keyof Eligibility, value: Answer) => void;
}) {
  const options: [Answer, string][] = [
    ["yes", "Yes"],
    ["no", "No"],
    ["", "Skip"],
  ];
  return (
    <fieldset className="question">
      <legend>{question}</legend>
      <p className="fine" id={`${name}-help`}>
        {help}
      </p>
      <div className="choices" role="presentation">
        {options.map(([option, label]) => (
          <label key={label} className="choice">
            <input
              type="radio"
              name={name}
              value={option}
              checked={value === option}
              aria-describedby={`${name}-help`}
              onChange={() => change(name, option)}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function EvidenceEditor({
  item,
  initialKind,
  save,
  cancel,
}: {
  item?: Evidence;
  initialKind: Kind;
  save: (entry: Evidence) => void;
  cancel: () => void;
}) {
  const { status } = useActivity();
  const title = useRef<HTMLInputElement>(null);
  const organization = useRef<HTMLInputElement>(null);
  const dates = useRef<HTMLInputElement>(null);
  const detail = useRef<HTMLTextAreaElement>(null);
  const url = useRef<HTMLInputElement>(null);
  const kind = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => title.current?.focus(), []);

  function commit() {
    try {
      const entry: Evidence = {
        id: item?.id ?? crypto.randomUUID(),
        source: item?.source ?? "manual",
        kind: kind.current?.value as Kind,
        title: title.current?.value.trim() ?? "",
        organization: organization.current?.value.trim() ?? "",
        dates: dates.current?.value.trim() ?? "",
        detail: detail.current?.value.trim() ?? "",
        url: httpsLink(url.current?.value.trim() ?? "", "the evidence link"),
      };
      if (!entry.title) throw new Error("Enter a title for this entry.");
      const encoder = new TextEncoder();
      if (
        encoder.encode(entry.title).length > 250 ||
        encoder.encode(entry.organization).length > 250 ||
        encoder.encode(entry.dates).length > 180 ||
        encoder.encode(entry.detail).length > 2000
      )
        throw new Error(
          "This entry is too long. Shorten its title, dates, or details.",
        );
      save(entry);
    } catch (error) {
      status(
        error instanceof Error ? error.message : "Could not add this entry.",
        true,
      );
    }
  }

  return (
    <div className="editor fields">
      <label>
        Entry type
        <select ref={kind} defaultValue={item?.kind ?? initialKind}>
          {Object.entries(kinds).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Title
        <input ref={title} defaultValue={item?.title} maxLength={170} />
      </label>
      <label>
        Organization
        <input
          ref={organization}
          defaultValue={item?.organization}
          maxLength={170}
        />
      </label>
      <label>
        Dates
        <input ref={dates} defaultValue={item?.dates} maxLength={110} />
      </label>
      <label>
        Details
        <textarea
          ref={detail}
          defaultValue={item?.detail}
          maxLength={2000}
          placeholder="Responsibilities, skills or outcomes you can support"
        />
      </label>
      <label>
        Evidence URL
        <input ref={url} type="url" defaultValue={item?.url} maxLength={400} />
      </label>
      <div className="row">
        <button type="button" className="secondary" onClick={commit}>
          {item ? "Update entry" : "Add to profile"}
        </button>
        <button type="button" className="quiet" onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
