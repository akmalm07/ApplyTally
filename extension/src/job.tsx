import { api } from "./api.js";
import { capturePage } from "./capture.js";
import {
  kinds,
  type Evidence,
  type FillAction,
  type FillResult,
  type Profile,
  type ResumeFile,
  type Review,
  type Target,
} from "./contracts.js";
import { fillPage } from "./fill.js";
import {
  chooseResume,
  loadResumeLibrary,
  saveDownload,
} from "./resume-library.js";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { useActivity } from "./ui.js";

export type Tier = "autofill" | "tailored";

const maxSelected = 8;
const docxMime =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const changedPage =
  "This job page changed. Check fit again from the tab where you want to apply.";

async function activePage(): Promise<chrome.tabs.Tab> {
  const [tab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });
  if (tab?.id == null || !tab.url)
    throw new Error(
      "Open a job in your browser and reopen ApplyTally from the toolbar.",
    );
  const url = new URL(tab.url);
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(url.hostname)
    )
  ) {
    throw new Error(
      "Open a job posting on an HTTPS website and reopen ApplyTally.",
    );
  }
  return tab;
}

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

async function applyToTarget(
  target: Target,
  action: FillAction,
): Promise<FillResult> {
  const tab = await activePage();
  if (tab.id !== target.tabId || tab.url !== target.url)
    throw new Error(changedPage);
  let result: FillResult | undefined;
  try {
    [result] = (
      await chrome.scripting.executeScript({
        target: target.documentId
          ? { tabId: target.tabId, documentIds: [target.documentId] }
          : { tabId: target.tabId },
        func: fillPage,
        args: [action, target.pageMark],
        world: "ISOLATED",
      })
    ).map((output) => output.result);
  } catch {
    throw new Error(changedPage);
  }
  if (!result) throw new Error(changedPage);
  if (result.kind === "error") throw new Error(result.message);
  return result;
}

function filename(job: string): string {
  const role = job
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return role ? `ApplyTally-${role}-Resume.docx` : "ApplyTally-Resume.docx";
}

async function asUpload(blob: Blob, name: string): Promise<ResumeFile> {
  if (blob.type !== docxMime || blob.size === 0 || blob.size > 150000)
    throw new Error("The résumé file could not be prepared.");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { base64: btoa(binary), mime: docxMime, name };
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
        <p className="fine">Based on the experience in your profile.</p>
      </div>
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
          : analysis.ranks.slice(0, 5),
      ),
  );
  const [filter, setFilter] = useState("");
  const [approval, setApproval] =
    useState<Extract<FillResult, { kind: "review" }>>();
  const approvalRef = useRef<typeof approval>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const approvalPanel = useRef<HTMLElement>(null);
  useLayoutEffect(() => heading.current?.focus(), []);
  useLayoutEffect(() => {
    if (approval) approvalPanel.current?.scrollIntoView({ block: "nearest" });
  }, [approval]);

  function showApproval(next?: typeof approval) {
    approvalRef.current = next;
    setApproval(next);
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
  const visible = sorted.filter(
    (item) =>
      !filter ||
      (filter === "matched" ? ranked.has(item.id) : filter === item.kind),
  );

  function select(id: string, checked: boolean) {
    if (checked && !selected.has(id) && selected.size >= limit) {
      status(`Choose up to ${limit} résumé entries.`, true);
      return;
    }
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    setSelected(next);
    showApproval();
    status();
  }

  function download() {
    void perform("Preparing your résumé…", async () => {
      const file = await api.resume(profile.contact, included);
      if (file.type !== docxMime)
        throw new Error("The résumé file could not be prepared.");
      // Downloading a tailored copy counts as tailoring for this job.
      const charge = resumeSelection?.tailored
        ? await bill(review, "tailored")
        : "";
      saveDownload(file, filename(analysis.job.title));
      status(["Résumé downloaded.", charge].filter(Boolean).join(" "));
    });
  }

  function reviewForm() {
    void perform("Checking the application form…", async () => {
      const resume = await asUpload(
        await api.resume(profile.contact, included),
        filename(analysis.job.title),
      );
      const result = await applyToTarget(target, {
        kind: "review",
        url: target.url,
        contact: profile.contact,
        resume,
      });
      if (result.kind !== "review")
        throw new Error("Could not prepare the application review.");
      showApproval(result);
      status("Review the fields before applying them.");
    });
  }

  function approve() {
    if (!approval) return;
    void perform("Filling approved fields…", async () => {
      if (approvalRef.current !== approval)
        throw new Error("The résumé selection changed. Review autofill again.");
      // Consume approval and recheck the document and form before billing.
      showApproval();
      await applyToTarget(target, {
        kind: "check",
        url: target.url,
        token: approval.token,
      });
      const charge = await bill(
        review,
        resumeSelection?.tailored ? "tailored" : "autofill",
      );
      const filled = await applyToTarget(target, {
        kind: "approve",
        url: target.url,
        token: approval.token,
      });
      if (filled.kind !== "filled")
        throw new Error("Could not finish filling the form.");
      status(
        [
          filled.filled.length
            ? `Filled ${filled.filled.join(", ")}.`
            : "No fields were filled.",
          filled.skipped.length
            ? `Review ${filled.skipped.join(", ")} manually.`
            : "",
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
      <ResumePreview profile={profile} included={included} />
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={!selected.size}
          onClick={reviewForm}
        >
          Review autofill
        </button>
        <button
          type="button"
          className="secondary"
          disabled={!selected.size}
          onClick={download}
        >
          Download DOCX
        </button>
      </div>
      <div>
        {approval && (
          <section className="fill-review" ref={approvalPanel}>
            <h2>Approve application autofill</h2>
            <p className="fine">
              These details will be entered on the job page. You submit the
              application.
            </p>
            <ul className="fill-list">
              {approval.fields.map((field, index) => (
                <li key={index}>
                  <strong>
                    {field.file ? `${field.label} · Attachment` : field.label}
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

function ResumePreview({
  profile: { contact },
  included,
}: {
  profile: Profile;
  included: Evidence[];
}) {
  const urls = [contact.linkedin, contact.github, contact.website]
    .filter(Boolean)
    .join(" · ");
  const labels = {
    experience: kinds.experience,
    project: "Projects",
    education: kinds.education,
    skill: "Skills",
    certification: "Certifications",
  };
  return (
    <details>
      <summary>Preview résumé</summary>
      <div className="document">
        <h2>{contact.name}</h2>
        <p className="fine">
          {[contact.email, contact.phone, contact.location]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {urls && <p className="fine">{urls}</p>}
        {Object.entries(labels).map(([kind, label]) => {
          const entries = included.filter((entry) => entry.kind === kind);
          if (!entries.length) return null;
          return (
            <Fragment key={kind}>
              <h3>{label}</h3>
              {entries.map((item) => (
                <Fragment key={item.id}>
                  <p className="section-entry">
                    <strong>
                      {[item.title, item.organization]
                        .filter(Boolean)
                        .join(" · ")}
                    </strong>
                  </p>
                  {item.dates && <p className="fine">{item.dates}</p>}
                  {item.detail && <p>{item.detail}</p>}
                  {item.url && <p className="fine">{item.url}</p>}
                </Fragment>
              ))}
            </Fragment>
          );
        })}
      </div>
    </details>
  );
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
  } catch {
    // The applicant may open the extension when a non-web tab is active.
  }
}
