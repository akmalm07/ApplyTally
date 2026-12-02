import { api } from "./api.js";
import {
  kinds,
  type Contact,
  type Evidence,
  type Kind,
  type Profile,
  type ProfileDraft,
} from "./contracts.js";
import { byId, button, el, perform, status } from "./ui.js";
import { ResumeImport } from "./resume-import.js";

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

function httpsLink(value: string, label: string): string {
  if (!value) return "";
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.href.length > 500
  ) {
    throw new Error(`Enter a valid HTTPS address for ${label}.`);
  }
  return url.href;
}

function githubHandle(value: string): string {
  const url = URL.parse(value);
  const handle = url
    ? /^(www\.)?github\.com$/i.test(url.hostname) &&
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port
      ? /^\/([^/]+)\/?$/.exec(url.pathname)?.[1]
      : undefined
    : value;
  if (
    !handle ||
    !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/i.test(handle) ||
    handle.includes("--")
  ) {
    throw new Error("Enter a GitHub username or profile URL.");
  }
  return handle;
}

export class ProfileView {
  private evidence: Evidence[] = [];
  private form = byId<HTMLFormElement>("profile-form");
  private changed: (profile: Profile | undefined) => Promise<void>;
  private resumeImport: ResumeImport;

  constructor(
    changed: (profile: Profile | undefined) => Promise<void>,
    savedVersion: () => Promise<void>,
  ) {
    this.changed = changed;
    this.resumeImport = new ResumeImport(
      (key) => this.input(key).value,
      (values, evidence) => {
        this.merge(evidence);
        if (values.name && !this.input("name").value.trim())
          this.input("name").value = values.name;
        if (values.email && !this.input("email").value.trim())
          this.input("email").value = values.email;
        this.saveDraft();
      },
      savedVersion,
    );
    this.form.addEventListener("input", (event) => {
      if (
        event.target instanceof HTMLInputElement &&
        Object.hasOwn(emptyContact, event.target.name)
      ) {
        this.saveDraft();
      }
    });
    for (const [id, kind] of [
      ["add-experience", "experience"],
      ["add-skill", "skill"],
      ["add-evidence", "education"],
    ] as const) {
      byId(id).addEventListener("click", () =>
        this.edit(undefined, kind, byId(id)),
      );
    }
    byId("github-import").addEventListener("click", () => {
      void perform("Importing public GitHub repositories…", async () => {
        const field = this.input("github");
        const handle = githubHandle(field.value.trim());
        const items = await api.github(handle);
        this.merge(items);
        field.value = `https://github.com/${handle}`;
        this.saveDraft();
        status(
          items.length
            ? `Imported ${items.length} GitHub projects. Review them before saving.`
            : "No eligible public repositories were found.",
        );
      });
    });
    const files = byId<HTMLInputElement>("linkedin-files");
    byId("linkedin-import").addEventListener("click", () => files.click());
    files.addEventListener("change", () => {
      const selected = Array.from(files.files ?? []);
      files.value = "";
      if (!selected.length) return;
      void perform("Reading your LinkedIn export…", async () => {
        if (selected.length > 4)
          throw new Error("Choose up to four supported LinkedIn CSVs.");
        const items: Evidence[] = [];
        for (const file of selected) items.push(...(await api.linkedin(file)));
        this.merge(items);
        this.saveDraft();
        status(
          items.length
            ? `Read ${items.length} LinkedIn entries. Review them before saving.`
            : "The selected files did not contain any entries.",
        );
      });
    });
    this.form.addEventListener("submit", (event) => {
      event.preventDefault();
      void perform("Saving and indexing your profile…", () => this.save());
    });
    byId("clear-profile").addEventListener("click", () => {
      if (
        !window.confirm(
          "Clear this browser’s saved profile, résumé library and current job review?",
        )
      )
        return;
      void perform("Clearing your profile…", async () => {
        await this.changed(undefined);
        this.load(undefined);
        status("Profile cleared.");
      });
    });
  }

  load(profile: Profile | undefined, draft?: ProfileDraft) {
    byId("profile-title").textContent = profile
      ? "Edit your profile"
      : "Build your profile";
    this.resumeImport.reset();
    const source = draft ?? profile;
    this.evidence = [...(source?.evidence ?? [])];
    for (const key of Object.keys(emptyContact) as (keyof Contact)[]) {
      this.input(key).value = source?.contact[key] ?? "";
    }
    byId("clear-profile").hidden = !profile;
    byId("evidence-editor").replaceChildren();
    this.renderEvidence();
  }

  /** Offers the account email as the contact email while it is blank. */
  suggestEmail(email: string | undefined) {
    const input = this.input("email");
    if (email && !input.value.trim()) input.value = email;
  }

  private input(key: keyof Contact): HTMLInputElement {
    return this.form.elements.namedItem(key) as HTMLInputElement;
  }

  private saveDraft() {
    const contact = { ...emptyContact };
    for (const key of Object.keys(contact) as (keyof Contact)[]) {
      contact[key] = this.input(key).value;
    }
    const profileDraft: ProfileDraft = { contact, evidence: this.evidence };
    void chrome.storage.session.set({ profileDraft }).catch(() => {
      status(
        "The profile draft could not be kept when the popup closes.",
        true,
      );
    });
  }

  private merge(imported: Evidence[]) {
    const entries = new Map(this.evidence.map((item) => [item.id, item]));
    // Reimport keeps the version the applicant previously reviewed and edited.
    for (const item of imported)
      if (!entries.has(item.id)) entries.set(item.id, item);
    if (entries.size > maxEntries)
      throw new Error(
        "Your profile can hold 60 entries. Remove entries before importing again.",
      );
    this.evidence = [...entries.values()];
    this.renderEvidence();
  }

  private async save() {
    if (byId("evidence-editor").childElementCount)
      throw new Error("Add or cancel the open entry before saving.");
    if (!this.evidence.length)
      throw new Error(
        "Add at least one experience, education, skill, or project entry.",
      );
    const take = (key: keyof Contact) => this.input(key).value.trim();
    const repository = take("github");
    const contact: Contact = {
      name: take("name"),
      email: take("email"),
      phone: take("phone"),
      location: take("location"),
      github: repository
        ? `https://github.com/${githubHandle(repository)}`
        : "",
      linkedin: httpsLink(take("linkedin"), "LinkedIn"),
      website: httpsLink(take("website"), "your portfolio"),
    };
    if (!contact.name) throw new Error("Enter your name.");
    const index = await api.index(this.evidence);
    const profile = { contact, evidence: this.evidence, index };
    await this.changed(profile);
    this.load(profile);
    status("Profile saved. Open a job posting and check your fit.");
  }

  private renderEvidence() {
    byId("evidence-count").textContent = this.evidence.length
      ? `${this.evidence.length} of ${maxEntries} entries`
      : "Add or import your first entry.";
    const list = byId("evidence-list");
    list.replaceChildren();
    for (const item of this.evidence) {
      const row = el("li", "", "row between");
      const description = el("div");
      description.append(
        el("strong", item.title),
        el(
          "p",
          [kinds[item.kind], sourceLabels[item.source], item.organization]
            .filter(Boolean)
            .join(" · "),
          "fine",
        ),
      );
      const controls = el("div", "", "row");
      const edit = button("Edit", "quiet", () => this.edit(item));
      edit.setAttribute("aria-label", `Edit ${item.title}`);
      const remove = button("Remove", "quiet danger", () => {
        this.evidence = this.evidence.filter((entry) => entry.id !== item.id);
        byId("evidence-editor").replaceChildren();
        this.renderEvidence();
        this.saveDraft();
      });
      remove.setAttribute("aria-label", `Remove ${item.title}`);
      controls.append(edit, remove);
      row.append(description, controls);
      list.append(row);
    }
  }

  private edit(
    item?: Evidence,
    initialKind: Kind = "experience",
    opener = document.activeElement,
  ) {
    if (!item && this.evidence.length >= maxEntries) {
      status("Your profile already has 60 entries.", true);
      return;
    }
    const target = byId("evidence-editor");
    const editor = el("div", "", "editor fields");
    const wrap = (name: string, node: HTMLElement) => {
      const label = el("label", name);
      label.append(node);
      editor.append(label);
    };
    const kind = el("select");
    for (const [value, title] of Object.entries(kinds)) {
      const option = el("option", title);
      option.value = value;
      kind.append(option);
    }
    kind.value = item?.kind ?? initialKind;
    wrap("Entry type", kind);
    const field = (label: string, value: string | undefined, max: number) => {
      const input = el("input");
      input.maxLength = max;
      input.value = value ?? "";
      wrap(label, input);
      return input;
    };
    const title = field("Title", item?.title, 170);
    const organization = field("Organization", item?.organization, 170);
    const dates = field("Dates", item?.dates, 110);
    const detail = el("textarea");
    detail.value = item?.detail ?? "";
    detail.maxLength = 2000;
    detail.placeholder = "Responsibilities, skills or outcomes you can support";
    wrap("Details", detail);
    const url = field("Evidence URL", item?.url, 400);
    url.type = "url";
    const actions = el("div", "", "row");
    actions.append(
      button(item ? "Update entry" : "Add to profile", "secondary", () => {
        try {
          const entry: Evidence = {
            id: item?.id ?? crypto.randomUUID(),
            source: item?.source ?? "manual",
            kind: kind.value as Kind,
            title: title.value.trim(),
            organization: organization.value.trim(),
            dates: dates.value.trim(),
            detail: detail.value.trim(),
            url: httpsLink(url.value.trim(), "the evidence link"),
          };
          if (!entry.title) throw new Error("Enter a title for this entry.");
          const encoder = new TextEncoder();
          if (
            encoder.encode(entry.title).length > 250 ||
            encoder.encode(entry.organization).length > 250 ||
            encoder.encode(entry.dates).length > 180 ||
            encoder.encode(entry.detail).length > 2000
          ) {
            throw new Error(
              "This entry is too long. Shorten its title, dates, or details.",
            );
          }
          this.evidence = item
            ? this.evidence.map((old) => (old.id === item.id ? entry : old))
            : [...this.evidence, entry];
          target.replaceChildren();
          this.renderEvidence();
          this.saveDraft();
          status();
          if (item) byId("add-evidence").focus();
          else if (opener instanceof HTMLElement) opener.focus();
        } catch (error) {
          status(
            error instanceof Error
              ? error.message
              : "Could not add this entry.",
            true,
          );
        }
      }),
      button("Cancel", "quiet", () => {
        target.replaceChildren();
        if (opener instanceof HTMLElement) opener.focus();
      }),
    );
    editor.append(actions);
    target.replaceChildren(editor);
    title.focus();
  }
}
