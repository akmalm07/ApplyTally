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
import { byId, button, el, perform, status } from "./ui.js";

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
        // Chrome reports the document; elsewhere the page mark alone binds it.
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

export class JobView {
  private profile: Profile | undefined;
  private review: Review | undefined;
  private selected: Set<string> | undefined;
  private filter = "";
  private approval = 0;

  constructor(
    private readonly showProfile: () => void,
    private readonly showLibrary: () => void,
    private readonly bill: (review: Review, tier: Tier) => Promise<string>,
  ) {}

  load(profile: Profile | undefined, review?: Review) {
    this.profile = profile;
    this.review = review;
    this.selected = undefined;
    this.filter = "";
    this.approval++;
    this.render();
  }

  private render() {
    const root = byId("job-content");
    root.replaceChildren();
    if (!this.profile) {
      const empty = el("div", "", "ready");
      empty.append(
        el("div"),
        button("Set up your profile", "primary", this.showProfile),
      );
      empty.firstElementChild!.append(
        el("h1", "Check a job"),
        el(
          "p",
          "Add your experience to see how it matches the jobs you find.",
          "intro",
        ),
      );
      root.append(empty);
      return;
    }
    if (!this.review) {
      this.renderReady(root);
      return;
    }
    const { analysis, target, resumeSelection } = this.review;
    const domain = new URL(target.url).hostname;
    root.append(el("h1", analysis.job.title));
    const metadata = [analysis.job.organization, analysis.job.location]
      .filter(Boolean)
      .join(" · ");
    if (metadata) root.append(el("p", metadata, "intro"));
    root.append(el("p", domain, "source-line"));
    const score = el("div", "", "fit-summary");
    const scoreTitle = el("div", "", "row between fit-head");
    scoreTitle.append(
      el("span", "Profile fit"),
      el("strong", `${analysis.fitScore}/100`, "score"),
    );
    const meter = el("meter");
    meter.min = 0;
    meter.max = 100;
    meter.value = analysis.fitScore;
    meter.setAttribute("aria-label", "Profile fit score");
    score.append(
      scoreTitle,
      meter,
      el("p", "Based on the experience in your profile.", "fine"),
    );
    root.append(score);
    if (analysis.resume && resumeSelection) {
      const result = el("section", "", "section version");
      const best = el(
        "h2",
        resumeSelection.tailored ? "Tailored résumé" : "Best saved résumé",
      );
      const message = resumeSelection.tailored
        ? resumeSelection.saved
          ? "Your tailored copy is in the résumé library."
          : "Your library is full of résumés you added. Remove one to keep tailored copies. You can still review and download this one."
        : analysis.resume.needsTailoring
          ? `Estimated coverage ${analysis.resume.coverage}%. Your saved evidence did not yield a different version.`
          : `Estimated coverage ${analysis.resume.coverage}% of job requirements.`;
      result.append(
        best,
        el("p", resumeSelection.name),
        el("p", message, "fine"),
      );
      if (resumeSelection.baseName)
        result.append(el("p", `Based on ${resumeSelection.baseName}`, "fine"));
      result.append(button("Open résumé library", "quiet", this.showLibrary));
      root.append(result);
    }

    const items = new Map(this.profile.evidence.map((item) => [item.id, item]));
    const matches = el("section", "", "section");
    const list = el("ul", "", "matches");
    matches.append(el("h2", "Job requirements"), list);
    for (const match of analysis.matches) {
      const row = el("li");
      const label =
        match.requirement.importance === "required" ? "Required" : "Preferred";
      row.append(
        el("p", label, "requirement-type"),
        el("p", match.requirement.text),
      );
      const evidence = match.evidenceIds
        .map((id) => items.get(id)?.title)
        .filter(Boolean);
      row.append(
        el(
          "p",
          evidence.length
            ? `Related evidence · ${evidence.join(", ")}`
            : "No related evidence in your profile.",
          evidence.length ? "fine" : "fine gap",
        ),
      );
      list.append(row);
    }
    const actions = el("div", "", "actions");
    if (!this.selected) {
      actions.append(
        button("Continue to résumé", "primary", () => {
          this.selected = new Set(
            resumeSelection
              ? resumeSelection.evidence.map(({ id }) => id)
              : analysis.ranks.slice(0, 5),
          );
          this.render();
          byId("resume-heading").focus();
        }),
      );
    }
    actions.append(
      button("Check this tab again", "quiet", () => this.analyze()),
      button("Edit profile", "quiet", this.showProfile),
    );
    root.append(actions, matches);
    if (this.selected) this.renderResume(root);
  }

  private renderReady(root: HTMLElement) {
    const ready = el("div", "", "ready");
    const lead = el("div", "", "lead");
    lead.append(
      el("h1", "Check this job"),
      el(
        "p",
        "Open an individual job posting. ApplyTally will compare its requirements with the evidence you saved.",
        "intro",
      ),
    );
    const actions = el("div", "", "actions");
    actions.append(
      button("Check fit", "primary", () => this.analyze()),
      button("Edit profile", "secondary", this.showProfile),
    );
    ready.append(lead, actions);
    root.append(ready);
  }

  private analyze() {
    const profile = this.profile;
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
        const review: Review = {
          target,
          analysis,
          profileDigest: profile.index.digest,
          resumeSelection: await chooseResume(versions, analysis, target.url),
        };
        await chrome.storage.session.set({ review });
        this.load(profile, review);
        status();
      },
    );
  }

  private renderResume(root: HTMLElement) {
    const profile = this.profile!;
    const review = this.review!;
    const selected = this.selected!;
    const limit = Math.max(
      maxSelected,
      review.resumeSelection?.evidence.length ?? 0,
    );
    const section = el("section", "", "section");
    const title = el("h2", "Tailor your résumé");
    title.id = "resume-heading";
    title.tabIndex = -1;
    const ranked = new Map(
      review.analysis.ranks.map((id, index) => [id, index]),
    );
    const orderedProfile = [...profile.evidence].sort(
      (a, b) => (ranked.get(a.id) ?? Infinity) - (ranked.get(b.id) ?? Infinity),
    );
    const byID = new Map<string, Evidence>();
    for (const entry of [
      ...(review.resumeSelection?.evidence ?? []),
      ...orderedProfile,
    ]) {
      if (!byID.has(entry.id)) byID.set(entry.id, entry);
    }
    const sorted = [...byID.values()];
    const tools = el("div", "", "row between");
    const note = el("p", "", "fine");
    const filter = el("select");
    filter.setAttribute("aria-label", "Filter evidence");
    const options = [
      ["", "All evidence"],
      ["matched", "Related evidence"],
      ...Object.entries(kinds),
    ];
    for (const [value, label] of options) {
      const option = el("option", label);
      option.value = value ?? "";
      filter.append(option);
    }
    filter.value = this.filter;
    tools.append(note, filter);
    const list = el("ul", "", "entries");
    const preview = el("details");
    const paper = el("div", "", "document");
    const previewTitle = el("summary", "Preview résumé");
    preview.append(previewTitle, paper);
    const controls = el("div", "", "actions");
    const approvalPanel = el("div");
    const included = () => sorted.filter((item) => selected.has(item.id));
    const downloadButton = button("Download DOCX", "secondary", () => {
      void perform("Preparing your résumé…", async () => {
        const file = await api.resume(profile.contact, included());
        if (file.type !== docxMime)
          throw new Error("The résumé file could not be prepared.");
        // Downloading a tailored copy counts as tailoring for this job.
        const charge = review.resumeSelection?.tailored
          ? await this.bill(review, "tailored")
          : "";
        saveDownload(file, filename(review.analysis.job.title));
        status(["Résumé downloaded.", charge].filter(Boolean).join(" "));
      });
    });
    const fillButton = button("Review autofill", "primary", () => {
      void perform("Checking the application form…", async () => {
        const name = filename(review.analysis.job.title);
        const resume = await asUpload(
          await api.resume(profile.contact, included()),
          name,
        );
        const result = await applyToTarget(review.target, {
          kind: "review",
          url: review.target.url,
          contact: profile.contact,
          resume,
        });
        if (result.kind !== "review")
          throw new Error("Could not prepare the application review.");
        this.renderApproval(approvalPanel, review, result);
        status("Review the fields before applying them.");
      });
    });
    controls.append(fillButton, downloadButton);
    const drawPreview = () => {
      const contact = profile.contact;
      note.textContent = `${selected.size} of ${limit} entries selected`;
      downloadButton.disabled = fillButton.disabled = selected.size === 0;
      paper.replaceChildren(
        el("h2", contact.name),
        el(
          "p",
          [contact.email, contact.phone, contact.location]
            .filter(Boolean)
            .join(" · "),
          "fine",
        ),
      );
      const urls = [contact.linkedin, contact.github, contact.website]
        .filter(Boolean)
        .join(" · ");
      if (urls) paper.append(el("p", urls, "fine"));
      for (const kind of [
        "experience",
        "project",
        "education",
        "skill",
        "certification",
      ] as const) {
        const sectionEntries = included().filter(
          (entry) => entry.kind === kind,
        );
        if (!sectionEntries.length) continue;
        paper.append(
          el(
            "h3",
            kind === "project"
              ? "Projects"
              : kind === "skill"
                ? "Skills"
                : kind === "certification"
                  ? "Certifications"
                  : kinds[kind],
          ),
        );
        for (const item of sectionEntries) {
          paper.append(el("p", "", "section-entry"));
          paper.lastElementChild!.append(
            el(
              "strong",
              [item.title, item.organization].filter(Boolean).join(" · "),
            ),
          );
          if (item.dates) paper.append(el("p", item.dates, "fine"));
          if (item.detail) paper.append(el("p", item.detail));
          if (item.url) paper.append(el("p", item.url, "fine"));
        }
      }
    };
    const drawEntries = () => {
      list.replaceChildren();
      for (const item of sorted) {
        if (this.filter === "matched" && !ranked.has(item.id)) continue;
        if (
          this.filter &&
          this.filter !== "matched" &&
          this.filter !== item.kind
        )
          continue;
        list.append(
          this.evidenceOption(
            item,
            ranked.has(item.id),
            selected,
            limit,
            () => {
              this.approval++;
              approvalPanel.replaceChildren();
              drawPreview();
            },
          ),
        );
      }
      if (!list.childElementCount)
        list.append(el("li", "No entries in this filter.", "fine"));
    };
    filter.addEventListener("change", () => {
      this.filter = filter.value;
      drawEntries();
    });
    drawEntries();
    drawPreview();
    section.append(title, tools, list, preview, controls, approvalPanel);
    root.append(section);
  }

  private evidenceOption(
    item: Evidence,
    related: boolean,
    selected: Set<string>,
    limit: number,
    changed: () => void,
  ) {
    const entry = el("li");
    const label = el("label", "", "review-evidence");
    const check = el("input");
    check.type = "checkbox";
    check.checked = selected.has(item.id);
    check.addEventListener("change", () => {
      if (check.checked && !selected.has(item.id) && selected.size >= limit) {
        check.checked = false;
        status(`Choose up to ${limit} résumé entries.`, true);
        return;
      }
      if (check.checked) selected.add(item.id);
      else selected.delete(item.id);
      status();
      changed();
    });
    const description = el("span");
    description.append(
      el("strong", item.title),
      el("span", ` · ${kinds[item.kind]}`, "fine"),
    );
    if (related) description.append(el("span", " · Related", "fine"));
    label.append(check, description);
    entry.append(label);
    return entry;
  }

  private renderApproval(
    root: HTMLElement,
    review: Review,
    result: Extract<FillResult, { kind: "review" }>,
  ) {
    const target = review.target;
    const tier: Tier = review.resumeSelection?.tailored
      ? "tailored"
      : "autofill";
    const revision = ++this.approval;
    const panel = el("section", "", "fill-review");
    const list = el("ul", "", "fill-list");
    for (const field of result.fields) {
      const line = el("li");
      line.append(
        el("strong", field.file ? `${field.label} · Attachment` : field.label),
        el("span", field.value),
      );
      list.append(line);
    }
    const actions = el("div", "", "actions");
    const approve = button("Approve & fill", "primary", () => {
      void perform("Filling approved fields…", async () => {
        if (revision !== this.approval)
          throw new Error(
            "The résumé selection changed. Review autofill again.",
          );
        // This approval is used up either way. Confirm the reviewed page and
        // form still match before charging, so a refused fill is never billed.
        root.replaceChildren();
        await applyToTarget(target, {
          kind: "check",
          url: target.url,
          token: result.token,
        });
        const charge = await this.bill(review, tier);
        const filled = await applyToTarget(target, {
          kind: "approve",
          url: target.url,
          token: result.token,
        });
        if (filled.kind !== "filled")
          throw new Error("Could not finish filling the form.");
        const notes = [
          filled.filled.length
            ? `Filled ${filled.filled.join(", ")}.`
            : "No fields were filled.",
          filled.skipped.length
            ? `Review ${filled.skipped.join(", ")} manually.`
            : "",
          "Review the application before submitting.",
          charge,
        ];
        status(notes.filter(Boolean).join(" "));
      });
    });
    actions.append(
      approve,
      button("Cancel", "quiet", () => {
        this.approval++;
        root.replaceChildren();
        status("Autofill canceled.");
      }),
    );
    panel.append(
      el("h2", "Approve application autofill"),
      el(
        "p",
        "These details will be entered on the job page. You submit the application.",
        "fine",
      ),
      list,
      actions,
    );
    root.replaceChildren(panel);
    panel.scrollIntoView({ block: "nearest" });
  }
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
