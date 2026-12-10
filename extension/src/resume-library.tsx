import { api } from "./api.js";
import {
  kinds,
  type Analysis,
  type Contact,
  type Evidence,
  type OriginalResume,
  type ResumeSelection,
  type ResumeVersion,
} from "./contracts.js";
import { useEffect, useState } from "react";
import { useActivity } from "./ui.js";

const storageKey = "resumeLibrary";
const versionLimit = 12;
const bytesLimit = 8_000_000;

export async function loadResumeLibrary(): Promise<ResumeVersion[]> {
  const stored = await chrome.storage.local.get<{
    resumeLibrary?: ResumeVersion[];
  }>(storageKey);
  return stored.resumeLibrary ?? [];
}

const fits = (versions: ResumeVersion[]) =>
  versions.length <= versionLimit &&
  new TextEncoder().encode(JSON.stringify(versions)).byteLength <= bytesLimit;

/**
 * Saves a version. When the library is full, a new tailored copy replaces
 * the oldest tailored copy; résumés the applicant added are never removed.
 */
async function addVersion(
  version: ResumeVersion,
): Promise<ResumeVersion | undefined> {
  return navigator.locks.request(storageKey, async () => {
    const versions = await loadResumeLibrary();
    const existing = versions.find((item) => item.id === version.id);
    if (existing) return existing;
    let next = [...versions, version];
    while (!fits(next) && version.tailoredFor) {
      const oldest = next
        .filter((item) => item.tailoredFor && item.id !== version.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      if (!oldest) break;
      next = next.filter((item) => item.id !== oldest.id);
    }
    if (!fits(next)) return undefined;
    await chrome.storage.local.set({ [storageKey]: next });
    return version;
  });
}

/** Removes every saved résumé version from this browser. */
export async function clearResumeLibrary() {
  await navigator.locks.request(storageKey, () =>
    chrome.storage.local.remove(storageKey),
  );
}

/** Removes one saved résumé version. */
export async function removeResumeVersion(id: string) {
  await navigator.locks.request(storageKey, async () => {
    const current = await loadResumeLibrary();
    await chrome.storage.local.set({
      [storageKey]: current.filter((item) => item.id !== id),
    });
  });
}

export async function saveImportedResume(
  name: string,
  evidence: Evidence[],
  original: OriginalResume,
) {
  name = name.trim();
  if (!name || name.length > 80)
    throw new Error("Enter a version name under 80 characters.");
  if (!evidence.length) throw new Error("Select at least one résumé entry.");
  const version: ResumeVersion = {
    id: crypto.randomUUID(),
    name,
    evidence,
    original,
    createdAt: new Date().toISOString(),
  };
  if (!(await addVersion(version)))
    throw new Error(
      "Your résumé library is full. Remove a version before saving another.",
    );
}

export async function chooseResume(
  versions: ResumeVersion[],
  analysis: Analysis,
  jobUrl: string,
): Promise<ResumeSelection | undefined> {
  const recommendation = analysis.resume;
  if (!recommendation) return;
  const best = versions.find((version) => version.id === recommendation.bestId);
  if (!best) return;
  const jobPage = new URL(jobUrl);
  jobPage.hash = "";
  jobPage.search = "";
  if (!recommendation.tailored?.length) {
    return {
      id: best.id,
      name: best.name,
      evidence: best.evidence,
      // Reusing a copy tailored for another job is billed as autofill; only a
      // copy tailored for this job page is billed as tailoring.
      tailored: Boolean(best.tailoredFor) && best.tailoredUrl === jobPage.href,
      saved: true,
      baseName: versions.find((version) => version.id === best.tailoredFrom)
        ?.name,
    };
  }
  const { job } = analysis;
  const tailoredFor = [job.title, job.organization].filter(Boolean).join(" · ");
  const evidence = recommendation.tailored;
  const key = JSON.stringify([
    jobPage.href,
    tailoredFor.toLowerCase(),
    job.requirements.map(({ text }) => text.toLowerCase()).sort(),
    evidence,
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  const id =
    "tailored-" +
    Array.from(new Uint8Array(digest).slice(0, 16), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  const candidate: ResumeVersion = {
    id,
    name: `Tailored · ${tailoredFor.slice(0, 67)}`,
    evidence,
    createdAt: new Date().toISOString(),
    tailoredFor,
    tailoredUrl: jobPage.href,
    tailoredFrom: best.id,
  };
  const saved = await addVersion(candidate);
  return {
    id,
    name: saved?.name ?? candidate.name,
    evidence,
    tailored: true,
    saved: Boolean(saved),
    baseName:
      versions.find((version) => version.id === saved?.tailoredFrom)?.name ??
      best.name,
  };
}

export async function downloadOriginal(version: ResumeVersion) {
  if (!version.original) throw new Error("This version has no original file.");
  const { name, format, data } = version.original;
  const file =
    format === "text"
      ? new Blob([data], { type: "text/plain;charset=utf-8" })
      : new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], {
          type:
            format === "pdf"
              ? "application/pdf"
              : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        });
  saveDownload(file, name);
}

export function saveDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function ResumeLibraryView({
  active,
  add,
  contact,
  changed,
}: {
  active: boolean;
  add: () => void;
  contact?: Contact;
  changed: () => Promise<void>;
}) {
  const { perform, status } = useActivity();
  const [versions, setVersions] = useState<ResumeVersion[]>();
  useEffect(() => {
    let current = true;
    let changedSinceLoad = false;
    function refresh(
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) {
      const library = changes[storageKey];
      if (area !== "local" || !library) return;
      changedSinceLoad = true;
      setVersions(Array.isArray(library.newValue) ? library.newValue : []);
    }
    chrome.storage.onChanged.addListener(refresh);
    void loadResumeLibrary()
      .then((result) => {
        if (current && !changedSinceLoad) setVersions(result);
      })
      .catch(() => {
        if (current && active)
          status("Could not open the résumé library.", true);
      });
    return () => {
      current = false;
      chrome.storage.onChanged.removeListener(refresh);
    };
  }, [active, status]);

  function download(version: ResumeVersion) {
    void perform("Preparing your download…", async () => {
      if (version.original) {
        await downloadOriginal(version);
      } else {
        if (!contact)
          throw new Error(
            "Save your profile to add contact details to the tailored DOCX.",
          );
        const blob = await api.resume(contact, version.evidence, "pdf");
        saveDownload(blob, "ApplyTally-tailored-resume.pdf");
      }
      status("Résumé downloaded.");
    });
  }

  function remove(version: ResumeVersion) {
    if (
      !window.confirm(
        `Remove “${version.name}” from this browser’s résumé library?`,
      )
    )
      return;
    void perform("Removing résumé version…", async () => {
      await removeResumeVersion(version.id);
      await changed();
      setVersions(await loadResumeLibrary());
      status("Résumé version removed.");
    });
  }

  return (
    <>
      <h1>Résumé library</h1>
      <p className="intro" id="resume-library-count">
        {versions &&
          (versions.length
            ? `${versions.length} of ${versionLimit} versions saved in this browser.`
            : "Add a résumé to compare it with your next job posting.")}
      </p>
      <div className="actions">
        <button
          type="button"
          id="add-resume-version"
          className="primary"
          onClick={add}
        >
          Add résumé version
        </button>
      </div>
      <div id="resume-library">
        {versions
          ?.slice()
          .reverse()
          .map((version) => (
            <article className="section version" key={version.id}>
              <h2>{version.name}</h2>
              <p className="fine">{`${version.original ? `Original ${version.original.format === "pdf" ? "PDF" : version.original.format === "docx" ? "Word file" : "text"}` : "Tailored copy"} · ${version.evidence.length} ${version.evidence.length === 1 ? "entry" : "entries"}`}</p>
              <details>
                <summary>View résumé entries</summary>
                <ul className="entries">
                  {version.evidence.map((evidence) => (
                    <li key={evidence.id}>
                      <strong>{evidence.title}</strong>
                      <p className="fine">
                        {[
                          kinds[evidence.kind],
                          evidence.organization,
                          evidence.dates,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                      {evidence.detail && <p>{evidence.detail}</p>}
                    </li>
                  ))}
                </ul>
              </details>
              <div className="actions">
                <button
                  type="button"
                  className="secondary compact"
                  onClick={() => download(version)}
                >
                  {version.original ? "Download original" : "Download PDF"}
                </button>
                <button
                  type="button"
                  className="quiet danger"
                  aria-label={`Remove ${version.name}`}
                  onClick={() => remove(version)}
                >
                  Remove
                </button>
              </div>
            </article>
          ))}
      </div>
    </>
  );
}
