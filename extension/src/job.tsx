import { api } from "./api.js";
import {
  activePage,
  allowFrames,
  applyToForm,
  changedPage,
  loadProgress,
  saveProgress,
  scanForms,
  type PageForms,
} from "./application.js";
import { capturePage } from "./capture.js";
import {
  kinds,
  type ApplicationProgress,
  type EligibilityCheck,
  type Evidence,
  type FillResult,
  type FormTarget,
  type LetterJob,
  type Profile,
  type ResumeDraft,
  type ResumeFile,
  type Review,
  type Target,
} from "./contracts.js";
import {
  chooseResume,
  loadResumeLibrary,
  saveDownload,
} from "./resume-library.js";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useActivity } from "./ui.js";
import { isHighSchool, readEducation } from "./education.js";
import { checkCoverage, type Coverage } from "./coverage.js";
import { activity, newestFirst, startingSelection } from "./selection.js";

export type Tier = "autofill" | "tailored";

const maxSelected = 8;
const docxMime =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const pdfMime = "application/pdf";
type Format = "pdf" | "docx";

async function pageSnapshot() {
  const tab = await activePage();
  try {
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id! },
      func: capturePage,
      world: "ISOLATED",
    });
    if (injection?.result?.pageMark && injection.result.url === tab.url) {
      const target: Target = {
        tabId: tab.id!,
        // Chrome reports the document; in Firefox the page mark alone binds it.
        ...(injection.documentId && { documentId: injection.documentId }),
        pageMark: injection.result.pageMark,
        url: injection.result.url,
      };
      return { target, posting: injection.result.posting };
    }
  } catch {
    throw new Error(
      "Could not read this tab. Reopen ApplyTally from the toolbar on the job page.",
    );
  }
  throw new Error(changedPage);
}

function filename(
  job: string,
  document: "Resume" | "Cover-Letter",
  format: Format = "pdf",
): string {
  const role = job
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return role
    ? `ApplyTally-${role}-${document}.${format}`
    : `ApplyTally-${document}.${format}`;
}

function checkDocument(blob: Blob, format: Format) {
  if (
    blob.type !== (format === "pdf" ? pdfMime : docxMime) ||
    blob.size === 0 ||
    blob.size > 400000
  )
    throw new Error("The document could not be prepared.");
}

async function asFile(
  blob: Blob,
  name: string,
  format: Format,
): Promise<ResumeFile> {
  checkDocument(blob, format);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return {
    base64: btoa(binary),
    mime: format === "pdf" ? pdfMime : docxMime,
    name,
  };
}

/**
 * Prepares a document for upload as PDF, with a Word copy for upload
 * fields that accept only Word.
 */
async function asUpload(
  make: (format: Format) => Promise<Blob>,
  name: (format: Format) => string,
): Promise<ResumeFile> {
  const [pdf, docx] = await Promise.all([make("pdf"), make("docx")]);
  return {
    ...(await asFile(pdf, name("pdf"), "pdf")),
    alternate: await asFile(docx, name("docx"), "docx"),
  };
}

const topics: Record<EligibilityCheck["topic"], string> = {
  location: "Location",
  authorization: "Work authorization",
  sponsorship: "Visa sponsorship",
};
const verdicts: Record<EligibilityCheck["status"], string> = {
  fit: "Fits",
  conflict: "Doesn’t fit",
  unknown: "Unclear",
};

function Eligibility({
  checks,
  showProfile,
}: {
  checks: EligibilityCheck[];
  showProfile: () => void;
}) {
  const unanswered = checks.some((check) =>
    check.detail.startsWith("Answer this in your profile"),
  );
  return (
    <section className="section" aria-labelledby="eligibility-title">
      <h2 id="eligibility-title">Is this job for you?</h2>
      <ul className="checks">
        {checks.map((check) => (
          <li key={check.topic} className={`check ${check.status}`}>
            <p className="check-head">
              <span>{topics[check.topic]}</span>
              <strong className="verdict">{verdicts[check.status]}</strong>
            </p>
            <p>{check.detail}</p>
            {check.quote && (
              <p className="fine quote">From the posting: “{check.quote}”</p>
            )}
          </li>
        ))}
      </ul>
      {unanswered && (
        <button type="button" className="quiet" onClick={showProfile}>
          Answer in your profile
        </button>
      )}
    </section>
  );
}

export function JobView({
  profile,
  initialReview,
  showProfile,
  showLibrary,
  bill,
}: {
  profile: Profile | undefined;
  initialReview?: Review;
  showProfile: () => void;
  showLibrary: () => void;
  bill: (review: Review, tier: Tier) => Promise<string>;
}) {
  const { perform, status } = useActivity();
  const [review, setReview] = useState(initialReview);
  const [editing, setEditing] = useState(false);
  const [revision, setRevision] = useState(0);

  // An application already under way opens where the applicant left it.
  useEffect(() => {
    if (!initialReview) return;
    void loadProgress(initialReview).then((progress) => {
      if (progress?.steps.length || progress?.coverLetter) setEditing(true);
    });
  }, [initialReview]);

  function analyze() {
    if (!profile) return;
    void perform(
      "Reading the posting and matching your evidence…",
      async () => {
        const { target, posting } = await pageSnapshot();
        if (posting.text.length < 40)
          throw new Error(
            "This page has no readable job description. Open the full posting.",
          );
        const versions = await loadResumeLibrary();
        const analysis = await api.analyze(posting, profile, versions);
        const tab = await activePage();
        if (tab.id !== target.tabId || tab.url !== target.url)
          throw new Error(changedPage);
        const next: Review = {
          target,
          analysis,
          profileDigest: profile.index.digest,
          resumeSelection: await chooseResume(versions, analysis, target.url),
        };
        await chrome.storage.session.set({ review: next });
        setReview(next);
        setEditing(false);
        setRevision((value) => value + 1);
        status();
      },
    );
  }

  if (!profile)
    return (
      <div className="ready">
        <div>
          <h1>Check a job</h1>
          <p className="intro">
            Add your experience to see how it matches the jobs you find.
          </p>
        </div>
        <button type="button" className="primary" onClick={showProfile}>
          Set up your profile
        </button>
      </div>
    );

  if (!review)
    return (
      <div className="ready">
        <div className="lead">
          <h1>Check this job</h1>
          <p className="intro">
            Open an individual job posting. ApplyTally will compare its
            requirements with the evidence you saved.
          </p>
        </div>
        <div className="actions">
          <button type="button" className="primary" onClick={analyze}>
            Check fit
          </button>
          <button type="button" className="secondary" onClick={showProfile}>
            Edit profile
          </button>
        </div>
      </div>
    );

  const { analysis, target, resumeSelection } = review;
  const metadata = [analysis.job.organization, analysis.job.location]
    .filter(Boolean)
    .join(" · ");
  const items = new Map(profile.evidence.map((item) => [item.id, item]));
  const qualification = analysis.qualificationScore ?? analysis.fitScore;
  return (
    <>
      <h1>{analysis.job.title}</h1>
      {metadata && <p className="intro">{metadata}</p>}
      <p className="source-line">{new URL(target.url).hostname}</p>
      <div className="fit-summary">
        <div className="row between fit-head">
          <span>Profile fit</span>
          <strong className="score">{analysis.fitScore}/100</strong>
        </div>
        <meter
          min={0}
          max={100}
          value={analysis.fitScore}
          aria-label="Profile fit score"
        />
        <p className="fine">
          {qualification !== analysis.fitScore
            ? `Limited because this job conflicts with your answers below. Your qualifications alone score ${qualification}/100.`
            : "Based on the experience in your profile."}
        </p>
      </div>
      {analysis.eligibility && (
        <Eligibility checks={analysis.eligibility} showProfile={showProfile} />
      )}
      {analysis.resume && resumeSelection && (
        <section className="section version">
          <h2>
            {resumeSelection.tailored ? "Tailored résumé" : "Best saved résumé"}
          </h2>
          <p>{resumeSelection.name}</p>
          <p className="fine">
            {resumeSelection.tailored
              ? resumeSelection.saved
                ? "Your tailored copy is in the résumé library."
                : "Your library is full of résumés you added. Remove one to keep tailored copies. You can still review and download this one."
              : analysis.resume.needsTailoring
                ? `Estimated coverage ${analysis.resume.coverage}%. Your saved evidence did not yield a different version.`
                : `Estimated coverage ${analysis.resume.coverage}% of job requirements.`}
          </p>
          {resumeSelection.baseName && (
            <p className="fine">Based on {resumeSelection.baseName}</p>
          )}
          <button type="button" className="quiet" onClick={showLibrary}>
            Open résumé library
          </button>
        </section>
      )}
      <div className="actions">
        {!editing && (
          <button
            type="button"
            className="primary"
            onClick={() => setEditing(true)}
          >
            Continue to résumé
          </button>
        )}
        <button type="button" className="quiet" onClick={analyze}>
          Check this tab again
        </button>
        <button type="button" className="quiet" onClick={showProfile}>
          Edit profile
        </button>
      </div>
      <section className="section">
        <h2>Job requirements</h2>
        <ul className="matches">
          {analysis.matches.map(({ requirement, evidenceIds }, index) => {
            const evidence = evidenceIds
              .map((id) => items.get(id)?.title)
              .filter(Boolean);
            return (
              <li key={index}>
                <p className="requirement-type">
                  {requirement.importance === "required"
                    ? "Required"
                    : "Preferred"}
                </p>
                <p>{requirement.text}</p>
                <p className={evidence.length ? "fine" : "fine gap"}>
                  {evidence.length
                    ? `Related evidence · ${evidence.join(", ")}`
                    : "No related evidence in your profile."}
                </p>
              </li>
            );
          })}
        </ul>
      </section>
      {editing && (
        <ResumeReview
          key={revision}
          profile={profile}
          review={review}
          bill={bill}
        />
      )}
    </>
  );
}

type Approval = {
  result: Extract<FillResult, { kind: "review" }>;
  target: FormTarget;
  letter: boolean;
  elsewhere: boolean;
  host: string;
};

function paragraphsOf(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function formSummary(forms: PageForms | undefined, scanning: boolean) {
  if (scanning && !forms) return "Looking for an application form…";
  if (!forms) return "";
  if (forms.ambiguous)
    return "More than one form on this page could be the application. Download your résumé and fill in the form yourself.";
  const scan = forms.best?.scan;
  if (!scan)
    return "No application form found on this page. Download your résumé and upload it where the site asks for it.";
  const parts = [
    ...scan.fields,
    ...(scan.resume ? ["résumé upload"] : []),
    ...(scan.cover ? ["cover letter"] : []),
  ];
  if (!scan.fields.length && scan.resume && !scan.cover)
    return "This page asks for a résumé upload.";
  const where = forms.best!.target.frameId === 0 ? "" : " inside a frame";
  return `Application form found${where}: ${parts.join(", ")}.`;
}

function ResumeReview({
  profile,
  review,
  bill,
}: {
  profile: Profile;
  review: Review;
  bill: (review: Review, tier: Tier) => Promise<string>;
}) {
  const { perform, status } = useActivity();
  const { analysis, target, resumeSelection } = review;
  const [selected, setSelected] = useState(
    () =>
      new Set(
        resumeSelection
          ? resumeSelection.evidence.map(({ id }) => id)
          : startingSelection(analysis.ranks, profile.evidence),
      ),
  );
  const [filter, setFilter] = useState("");
  const [letter, setLetter] = useState("");
  const [letterCheck, setLetterCheck] = useState<{
    score: number;
    notes: string[];
  }>();
  const [draft, setDraft] = useState<ResumeDraft>();
  const [draftNotes, setDraftNotes] = useState<string[]>([]);
  const [progress, setProgress] = useState<ApplicationProgress>();
  const [forms, setForms] = useState<PageForms>();
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState("");
  const [approval, setApprovalState] = useState<Approval>();
  const approvalRef = useRef<Approval>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const approvalPanel = useRef<HTMLElement>(null);
  useLayoutEffect(() => heading.current?.focus(), []);
  useLayoutEffect(() => {
    if (approval) approvalPanel.current?.scrollIntoView({ block: "nearest" });
  }, [approval]);

  const continuing = !!progress?.steps.length;
  const letterJob: LetterJob = {
    title: analysis.job.title,
    organization: analysis.job.organization,
    requirements: analysis.job.requirements,
  };

  // Restore an application in progress, then look for the form quietly so
  // the actions match what the page asks for.
  useEffect(() => {
    let live = true;
    void loadProgress(review).then((saved) => {
      if (!live) return;
      if (saved) {
        setProgress(saved);
        setSelected(new Set(saved.selected));
        setLetter(saved.coverLetter?.join("\n\n") ?? "");
        setDraft(saved.resume);
      }
      // A failed scan is shown in the application block.
      rescan(!!saved?.steps.length, () => live).catch(() => undefined);
    });
    return () => {
      live = false;
    };
    // The review is fixed for this component's lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function rescan(next = continuing, live = () => true) {
    setScanning(true);
    try {
      const found = await scanForms(review, next);
      if (!live()) return found;
      setForms(found);
      setScanError("");
      return found;
    } catch (error) {
      if (live()) {
        setForms(undefined);
        setScanError(
          error instanceof Error ? error.message : "Could not read this tab.",
        );
      }
      throw error;
    } finally {
      if (live()) setScanning(false);
    }
  }

  async function remember(change: Partial<ApplicationProgress>) {
    const next: ApplicationProgress = {
      review: target.pageMark,
      tabId: target.tabId,
      selected: [...selected],
      steps: [],
      ...progress,
      ...change,
    };
    setProgress(next);
    await saveProgress(next);
    return next;
  }

  function showApproval(next?: Approval) {
    approvalRef.current = next;
    setApprovalState(next);
  }

  const limit = Math.max(maxSelected, resumeSelection?.evidence.length ?? 0);
  const ranked = new Map(analysis.ranks.map((id, index) => [id, index]));
  const orderedProfile = [...profile.evidence].sort(
    (a, b) => (ranked.get(a.id) ?? Infinity) - (ranked.get(b.id) ?? Infinity),
  );
  const byID = new Map<string, Evidence>();
  for (const entry of [
    ...(resumeSelection?.evidence ?? []),
    ...orderedProfile,
  ]) {
    if (!byID.has(entry.id)) byID.set(entry.id, entry);
  }
  const sorted = [...byID.values()];
  const included = sorted.filter((item) => selected.has(item.id));
  // Education is on every résumé and carries the graduation facts, so it
  // goes with drafts and letters even when it is not ticked.
  const education = profile.evidence.filter(
    (item) => item.kind === "education" && !selected.has(item.id),
  );
  const withEducation = [
    ...included.slice(0, Math.max(0, 20 - education.length)),
    ...education,
  ];
  const visible = sorted.filter(
    (item) =>
      !filter ||
      (filter === "matched" ? ranked.has(item.id) : filter === item.kind),
  );
  const paragraphs = paragraphsOf(letter);
  const scan = forms && !forms.ambiguous ? forms.best?.scan : undefined;
  const canFill = !!scan;
  const uploadOnly = !!scan && !scan.fields.length && !scan.cover;

  const coverage = checkCoverage(
    analysis.job.requirements,
    draft ?? previewDraft(withEducation),
    sorted,
    analysis.matches.map(({ evidenceIds }) =>
      evidenceIds.map((id) => byID.get(id)).find(Boolean),
    ),
  );

  function addEntry(item: Evidence) {
    if (!select(item.id, true)) return;
    status(
      draft
        ? `${item.title} is selected. Write the résumé again to include it.`
        : `${item.title} is now on your résumé.`,
    );
  }

  function select(id: string, checked: boolean): boolean {
    if (checked && !selected.has(id) && selected.size >= limit) {
      status(`Choose up to ${limit} résumé entries.`, true);
      return false;
    }
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
    showApproval();
    status();
    if (progress) void remember({ selected: [...next] });
    return true;
  }

  const style = profile.writing?.style;

  function writeResume() {
    void perform("Writing your résumé for this job…", async () => {
      const result = await api.resumeDraft(
        letterJob,
        withEducation,
        profile.contact,
        style,
      );
      // A résumé written for this job counts as tailoring.
      const charge = await bill(review, "tailored");
      setDraft(result.draft);
      setDraftNotes(result.notes);
      showApproval();
      await remember({ resume: result.draft, selected: [...selected] });
      status(
        [
          "Résumé written for this job on one page. Check the preview before you use it.",
          charge,
        ]
          .filter(Boolean)
          .join(" "),
      );
    });
  }

  function download(format: Format) {
    void perform("Preparing your résumé…", async () => {
      const file = await api.resume(
        profile.contact,
        draft ?? withEducation,
        format,
      );
      checkDocument(file, format);
      // Downloading a tailored copy counts as tailoring for this job.
      const charge =
        !draft && resumeSelection?.tailored
          ? await bill(review, "tailored")
          : "";
      saveDownload(file, filename(analysis.job.title, "Resume", format));
      status(["Résumé downloaded.", charge].filter(Boolean).join(" "));
    });
  }

  function writeLetter() {
    void perform("Writing your cover letter…", async () => {
      const drafted = await api.coverLetter(letterJob, withEducation, style);
      // A cover letter is tailored to this job, so it counts as tailoring.
      const charge = await bill(review, "tailored");
      setLetter(drafted.paragraphs.join("\n\n"));
      setLetterCheck({ score: drafted.styleScore, notes: drafted.notes });
      showApproval();
      await remember({
        coverLetter: drafted.paragraphs,
        selected: [...selected],
      });
      status(
        [
          "Cover letter written from your selected entries. Read and edit it before you use it.",
          charge,
        ]
          .filter(Boolean)
          .join(" "),
      );
    });
  }

  function keepLetter() {
    if (paragraphs.length) void remember({ coverLetter: paragraphs });
  }

  function downloadLetter(format: Format) {
    void perform("Preparing your cover letter…", async () => {
      const file = await api.coverLetterDocument(
        profile.contact,
        letterJob,
        paragraphs,
        format,
      );
      checkDocument(file, format);
      saveDownload(file, filename(analysis.job.title, "Cover-Letter", format));
      status("Cover letter downloaded.");
    });
  }

  function requestFrames() {
    if (!forms?.blocked.length) return;
    // The browser asks the applicant; this must start from the click.
    const asked = allowFrames(forms.blocked);
    void perform("Waiting for your permission…", async () => {
      if (!(await asked))
        throw new Error(
          "ApplyTally can’t fill a form inside that frame without access. You can still download your documents.",
        );
      await rescan();
      status("Access allowed. ApplyTally checked the form again.");
    });
  }

  function reviewForm() {
    void perform("Checking the application form…", async () => {
      const found = await rescan();
      if (!found.best || found.ambiguous)
        throw new Error(
          "Could not identify one application form. You can download the résumé and enter your details manually.",
        );
      const { target: form, scan: fields } = found.best;
      const resume = await asUpload(
        (format) => api.resume(profile.contact, draft ?? withEducation, format),
        (format) => filename(analysis.job.title, "Resume", format),
      );
      const withLetter = !!fields.cover && paragraphs.length > 0;
      const coverLetter = withLetter
        ? {
            file: await asUpload(
              (format) =>
                api.coverLetterDocument(
                  profile.contact,
                  letterJob,
                  paragraphs,
                  format,
                ),
              (format) => filename(analysis.job.title, "Cover-Letter", format),
            ),
            text: paragraphs.join("\n\n"),
          }
        : undefined;
      const result = await applyToForm(form, {
        kind: "review",
        url: form.url,
        contact: profile.contact,
        resume,
        coverLetter,
        continuing,
      });
      if (result.kind !== "review")
        throw new Error("Could not prepare the application review.");
      showApproval({
        result,
        target: form,
        letter: withLetter,
        elsewhere: !found.sameDocument,
        host: new URL(form.url).hostname,
      });
      status("Review the fields before applying them.");
    });
  }

  function approve() {
    if (!approval) return;
    void perform("Filling approved fields…", async () => {
      if (approvalRef.current !== approval)
        throw new Error("The résumé selection changed. Review autofill again.");
      const { target: form, result } = approval;
      // Consume approval and recheck the document and form before billing.
      showApproval();
      await applyToForm(form, {
        kind: "check",
        url: form.url,
        token: result.token,
      });
      const charge = await bill(
        review,
        draft || resumeSelection?.tailored || approval.letter
          ? "tailored"
          : "autofill",
      );
      const filled = await applyToForm(form, {
        kind: "approve",
        url: form.url,
        token: result.token,
      });
      if (filled.kind !== "filled")
        throw new Error("Could not finish filling the form.");
      const saved = await remember({
        selected: [...selected],
        ...(paragraphs.length && { coverLetter: paragraphs }),
        steps: [
          ...(progress?.steps ?? []),
          {
            host: approval.host,
            url: form.url,
            filled: filled.filled,
            at: Date.now(),
          },
        ].slice(-12),
      });
      status(
        [
          filled.filled.length
            ? `Filled ${filled.filled.join(", ")}.`
            : "No fields were filled.",
          filled.skipped.length
            ? `Review ${filled.skipped.join(", ")} manually.`
            : "",
          `Step ${saved.steps.length} saved. If the application continues on another step, open ApplyTally there to fill it.`,
          "Review the application before submitting.",
          charge,
        ]
          .filter(Boolean)
          .join(" "),
      );
    });
  }

  return (
    <section className="section">
      <h2 id="resume-heading" tabIndex={-1} ref={heading}>
        Tailor your résumé
      </h2>
      <div className="row between">
        <p className="fine">
          {selected.size} of {limit} entries selected
        </p>
        <select
          aria-label="Filter evidence"
          value={filter}
          onChange={(event) => setFilter(event.currentTarget.value)}
        >
          <option value="">All evidence</option>
          <option value="matched">Related evidence</option>
          {Object.entries(kinds).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <ul className="entries">
        {visible.map((item) => (
          <li key={item.id}>
            <label className="review-evidence">
              <input
                type="checkbox"
                checked={selected.has(item.id)}
                onChange={(event) =>
                  select(item.id, event.currentTarget.checked)
                }
              />
              <span>
                <strong>{item.title}</strong>
                <span className="fine"> · {kinds[item.kind]}</span>
                {ranked.has(item.id) && (
                  <span className="fine"> · Related</span>
                )}
              </span>
            </label>
          </li>
        ))}
        {!visible.length && (
          <li className="fine">No entries in this filter.</li>
        )}
      </ul>
      <section className="tailor" aria-labelledby="tailor-heading">
        <h3 id="tailor-heading">Résumé for this job</h3>
        <p className="fine">
          {draft
            ? "Written for this job from your selected entries, on one page. Only facts in your profile are used."
            : `ApplyTally can write a one-page résumé for this job from the entries above${style ? ", in your writing style" : ""}, using only facts from your profile. It counts as a tailored application. Without it, your entries are laid out as written.`}
        </p>
        {draftNotes.map((note) => (
          <p key={note} className="fine notice">
            {note}
          </p>
        ))}
        <div className="actions">
          <button
            type="button"
            id="write-resume"
            className={draft ? "quiet" : "secondary"}
            disabled={!selected.size}
            onClick={writeResume}
          >
            {draft ? "Write it again" : "Write tailored résumé"}
          </button>
        </div>
        <ResumePreview
          contact={profile.contact}
          draft={draft}
          included={withEducation}
        />
        <ResumeCheck
          coverage={coverage}
          selected={selected}
          written={!!draft}
          add={addEntry}
        />
      </section>

      <section className="application" aria-labelledby="application-heading">
        <h3 id="application-heading">This application</h3>
        <p className="form-summary" aria-live="polite">
          {scanError || formSummary(forms, scanning)}
        </p>
        {forms && !forms.sameDocument && !continuing && (
          <p className="fine notice">
            This tab no longer shows the job you checked. Fill it only if it is
            the application for {analysis.job.title}.
          </p>
        )}
        {!!forms?.blocked.length && (
          <div className="frame-access">
            <p className="fine">
              The form may be inside a frame from{" "}
              {forms.blocked
                .map((origin) => new URL(origin).hostname)
                .join(", ")}
              . ApplyTally needs your permission to read and fill it.
            </p>
            <button
              type="button"
              className="secondary compact"
              onClick={requestFrames}
            >
              Allow access to{" "}
              {forms.blocked
                .map((origin) => new URL(origin).hostname)
                .join(", ")}
            </button>
          </div>
        )}
        {progress && progress.steps.length > 0 && (
          <ol className="steps" aria-label="Application progress">
            {progress.steps.map((step, index) => (
              <li key={index}>
                <strong>
                  Step {index + 1} · {step.host}
                </strong>
                <span className="fine">
                  {step.filled.length
                    ? `Filled ${step.filled.join(", ")}`
                    : "Nothing filled"}
                </span>
              </li>
            ))}
          </ol>
        )}
        <div className="actions">
          {canFill && (
            <button
              type="button"
              className="primary"
              disabled={!selected.size}
              onClick={reviewForm}
            >
              {uploadOnly ? "Review résumé upload" : "Review autofill"}
            </button>
          )}
          <button
            type="button"
            className={canFill ? "secondary" : "primary"}
            disabled={!selected.size}
            onClick={() => download("pdf")}
          >
            Download résumé
          </button>
          <button
            type="button"
            className="quiet"
            disabled={!selected.size}
            onClick={() => download("docx")}
          >
            Word version
          </button>
          <button
            type="button"
            className="quiet"
            onClick={() => {
              void rescan().catch(() => undefined);
            }}
          >
            Scan page again
          </button>
        </div>
      </section>

      <section className="letter" aria-labelledby="letter-heading">
        <h3 id="letter-heading">Cover letter</h3>
        <p className="fine">
          {scan?.cover ? "This application asks for a cover letter. " : ""}A
          cover letter is separate from your résumé. ApplyTally writes it from
          the entries you selected, for this job, and counts it as a tailored
          application.
        </p>
        {letter ? (
          <>
            <label>
              Cover letter text
              <textarea
                rows={12}
                id="cover-letter-text"
                value={letter}
                onChange={(event) => {
                  setLetter(event.currentTarget.value);
                  showApproval();
                }}
                onBlur={keepLetter}
                maxLength={6500}
              />
            </label>
            {letterCheck && letterCheck.score >= 0 && (
              <p className="fine style-check">
                Checked against your writing: {letterCheck.score}/100 match.
              </p>
            )}
            {letterCheck && !style && (
              <p className="fine">
                Add something you wrote to your profile so letters sound like
                you.
              </p>
            )}
            {letterCheck?.notes.map((note) => (
              <p key={note} className="fine notice">
                {note}
              </p>
            ))}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={!paragraphs.length}
                onClick={() => downloadLetter("pdf")}
              >
                Download cover letter
              </button>
              <button
                type="button"
                className="quiet"
                disabled={!paragraphs.length}
                onClick={() => downloadLetter("docx")}
              >
                Word version
              </button>
              <button
                type="button"
                className="quiet"
                disabled={!selected.size}
                onClick={writeLetter}
              >
                Write it again
              </button>
            </div>
          </>
        ) : (
          <div className="actions">
            <button
              type="button"
              className={scan?.cover ? "primary" : "secondary"}
              disabled={!selected.size}
              onClick={writeLetter}
            >
              Write cover letter
            </button>
          </div>
        )}
      </section>

      <div>
        {approval && (
          <section className="fill-review" ref={approvalPanel}>
            <h2>Approve application autofill</h2>
            <p className="fine">
              These details will be entered on {approval.host}
              {approval.target.frameId === 0 ? "" : " in a frame on the page"}.
              You submit the application.
            </p>
            {approval.elsewhere && !continuing && (
              <p className="fine notice">
                This is not the job page you checked. Approve only if it is the
                application for {analysis.job.title}.
              </p>
            )}
            <ul className="fill-list">
              {approval.result.fields.map((field, index) => (
                <li key={index}>
                  <strong>
                    {field.key === "letter"
                      ? `${field.label} · Text`
                      : field.file
                        ? `${field.label} · Attachment`
                        : field.label}
                  </strong>
                  <span>{field.value}</span>
                </li>
              ))}
            </ul>
            <div className="actions">
              <button type="button" className="primary" onClick={approve}>
                Approve &amp; fill
              </button>
              <button
                type="button"
                className="quiet"
                onClick={() => {
                  showApproval();
                  status("Autofill canceled.");
                }}
              >
                Cancel
              </button>
            </div>
          </section>
        )}
      </div>
    </section>
  );
}

const coverageVerdicts: Record<Coverage["status"], [string, string]> = {
  named: ["fit", "Named"],
  available: ["unknown", "In your profile"],
  related: ["unknown", "Not named"],
  missing: ["conflict", "Not found"],
};

/** Shows which requirements the résumé names, and what could be added. */
function ResumeCheck({
  coverage,
  selected,
  written,
  add,
}: {
  coverage: Coverage[];
  selected: Set<string>;
  written: boolean;
  add: (item: Evidence) => void;
}) {
  const named = coverage.filter((item) => item.status === "named").length;
  const detail = ({ status, entry, amount }: Coverage) => {
    if (status === "missing")
      return "Not in your résumé or profile. If you have it, add it to your profile.";
    if (status === "related")
      return `No entry uses this wording. The closest is ${entry!.title}. If it shows this, say so in its details.`;
    if (status === "available")
      return selected.has(entry!.id)
        ? written
          ? `${entry!.title} covers this, but the written résumé doesn’t say so. Write it again to include it.`
          : `${entry!.title} covers this, but the résumé doesn’t say so.`
        : `${entry!.title} covers this, but isn’t selected.`;
    return amount ? "Check that you meet the amount it asks for." : "";
  };
  return (
    <section className="resume-check" aria-labelledby="coverage-heading">
      <h3 id="coverage-heading">Résumé check</h3>
      <p className="fine">
        This résumé names {named} of {coverage.length} requirements. This
        compares wording only; it doesn’t decide whether you qualify.
      </p>
      <ul className="checks">
        {coverage.map((item, index) => {
          const [tone, verdict] = coverageVerdicts[item.status];
          const note = detail(item);
          return (
            <li key={index} className={`check ${tone}`}>
              <p className="check-head">
                <span>
                  {item.requirement.importance === "required"
                    ? "Required"
                    : "Preferred"}
                </span>
                <strong className="verdict">{verdict}</strong>
              </p>
              <p>{item.requirement.text}</p>
              {note && <p className="fine">{note}</p>}
              {item.status === "available" && !selected.has(item.entry!.id) && (
                <button
                  type="button"
                  className="quiet"
                  onClick={() => add(item.entry!)}
                >
                  Add {item.entry!.title}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Shows the résumé as it will be laid out, without fitting to a page. */
function ResumePreview({
  contact,
  draft,
  included,
}: {
  contact: Profile["contact"];
  draft?: ResumeDraft;
  included: Evidence[];
}) {
  const shown = draft ?? previewDraft(included);
  const plain = (link: string) =>
    link.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  const line = [
    contact.location,
    contact.email,
    contact.phone,
    ...[contact.github, contact.linkedin, contact.website]
      .filter(Boolean)
      .map(plain),
  ]
    .filter(Boolean)
    .join(" | ");
  const work: [string, ResumeDraft["experience"], boolean] = [
    "Experience",
    shown.experience,
    false,
  ];
  const built: [string, ResumeDraft["experience"], boolean] = [
    "Projects",
    shown.projects,
    true,
  ];
  // Projects lead for applicants whose work history is short, as on the page.
  const sections: [string, ResumeDraft["experience"], boolean][] = [
    ...(shown.experience.length < 2 &&
    shown.projects.length > shown.experience.length
      ? [built, work]
      : [work, built]),
    ["Leadership & activities", shown.leadership, false],
    ["Certifications", shown.certifications, false],
  ];
  return (
    <details open={!!draft}>
      <summary>{draft ? "Preview tailored résumé" : "Preview résumé"}</summary>
      <div className="document resume-sheet">
        <h2>{contact.name}</h2>
        <p className="contact-line">{line}</p>
        {(shown.summary || shown.education.length > 0) && (
          <>
            <h3>
              {shown.summary && shown.education.length
                ? "Summary & education"
                : shown.summary
                  ? "Summary"
                  : "Education"}
            </h3>
            {shown.summary && <p>{shown.summary}</p>}
            {shown.education.map((entry, index) => (
              <div className="sheet-entry" key={index}>
                <p className="entry-line">
                  <span>
                    <strong>{entry.organization || entry.title}</strong>
                    {entry.location && ` | ${entry.location}`}
                  </span>
                  <span>{entry.dates}</span>
                </p>
                {entry.organization && entry.title && (
                  <p>
                    {[entry.title, entry.stack].filter(Boolean).join(" | ")}
                  </p>
                )}
                {entry.bullets.map((line, i) => {
                  const [label, ...rest] = line.split(": ");
                  return /^(Relevant Coursework|Honors)$/.test(label ?? "") ? (
                    <p key={i}>
                      <strong>{label}: </strong>
                      {rest.join(": ")}
                    </p>
                  ) : (
                    <p key={i}>{line}</p>
                  );
                })}
              </div>
            ))}
          </>
        )}
        {shown.skills.length > 0 && (
          <>
            <h3>Skills</h3>
            {shown.skills.map((group, index) => (
              <p key={index}>
                {group.label && <strong>{group.label}: </strong>}
                {group.items}
              </p>
            ))}
          </>
        )}
        {sections.map(([title, entries, project]) =>
          entries.length ? (
            <Fragment key={title}>
              <h3>{title}</h3>
              {entries.map((entry, index) => (
                <div className="sheet-entry" key={index}>
                  <p className="entry-line">
                    <span>
                      <strong>{entry.title}</strong>
                      {!project && entry.organization && (
                        <strong> | {entry.organization}</strong>
                      )}
                      {!project && entry.location && ` | ${entry.location}`}
                      {project &&
                        [entry.organization, entry.stack, entry.dates]
                          .filter(Boolean)
                          .map((part) => ` | ${part}`)
                          .join("")}
                    </span>
                    {!project && <span>{entry.dates}</span>}
                  </p>
                  {entry.url && <p className="fine">{plain(entry.url)}</p>}
                  {entry.bullets.length > 0 && (
                    <ul>
                      {entry.bullets.map((bullet, i) => (
                        <li key={i}>{bullet}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </Fragment>
          ) : null,
        )}
      </div>
    </details>
  );
}

/** Lays out entries as written, as the server does without a draft. */
function previewDraft(included: Evidence[]): ResumeDraft {
  const draft: ResumeDraft = {
    summary: "",
    education: [],
    skills: [],
    experience: [],
    projects: [],
    leadership: [],
    certifications: [],
  };
  const loose: string[] = [];
  for (const item of included) {
    const lines = item.detail
      .split("\n")
      .map((line) => line.replace(/^[\s•\-*·]+/, "").trim())
      .filter(Boolean);
    const stackLine = lines.find((line) =>
      /^(technologies|languages?|stack):/i.test(line),
    );
    const placeLine = lines.find((line) => /^location:/i.test(line));
    const entry = {
      evidenceId: item.id,
      title: item.title,
      organization: item.organization,
      location: placeLine?.replace(/^[^:]+:\s*/, "") ?? "",
      dates: item.dates,
      stack: stackLine?.replace(/^[^:]+:\s*/, "") ?? "",
      url: item.url,
      bullets: lines
        .filter((line) => line !== stackLine && line !== placeLine)
        .slice(0, 4),
    };
    if (item.kind === "skill") {
      if (item.detail)
        draft.skills.push({ label: item.title, items: lines.join(", ") });
      else loose.push(item.title);
    } else if (item.kind === "education") {
      if (
        isHighSchool(item) &&
        included.some(
          (other) => other.kind === "education" && !isHighSchool(other),
        )
      )
        continue;
      const fields = readEducation(item);
      draft.education.push({
        ...entry,
        stack: fields.gpa ? `GPA: ${fields.gpa}` : "",
        location: fields.location,
        bullets: [
          fields.coursework && `Relevant Coursework: ${fields.coursework}`,
          fields.honors && `Honors: ${fields.honors.split("\n").join("; ")}`,
        ].filter(Boolean),
      });
    } else if (item.kind === "project") draft.projects.push(entry);
    else if (item.kind === "certification")
      draft.certifications.push({ ...entry, bullets: [] });
    else if (activity.test(`${item.organization} ${item.title}`))
      draft.leadership.push(entry);
    else draft.experience.push(entry);
  }
  if (loose.length)
    draft.skills.push({ label: "Skills", items: loose.join(", ") });
  draft.experience = newestFirst(draft.experience);
  draft.leadership = newestFirst(draft.leadership);
  return draft;
}

export async function restoreReview(
  profile: Profile,
): Promise<Review | undefined> {
  const stored = (await chrome.storage.session.get("review")).review as
    Review | undefined;
  if (!stored || stored.profileDigest !== profile.index.digest) return;
  try {
    const tab = await activePage();
    if (tab.id === stored.target.tabId && tab.url === stored.target.url) {
      const [active] = await chrome.scripting.executeScript({
        target: { tabId: stored.target.tabId },
        func: () => ({
          url: window.location.href,
          pageMark: (
            globalThis as typeof globalThis & { applytallyPage?: string }
          ).applytallyPage,
        }),
        world: "ISOLATED",
      });
      if (
        stored.target.pageMark &&
        active?.result?.pageMark === stored.target.pageMark &&
        active.documentId === stored.target.documentId &&
        active.result.url === stored.target.url
      )
        return stored;
    }
    // A later step of an application already filled in this tab keeps the
    // review, so the same documents and billing apply.
    if (
      tab.id === stored.target.tabId &&
      (await loadProgress(stored))?.steps.length
    )
      return stored;
  } catch {
    // The applicant may open the extension when a non-web tab is active.
  }
}
