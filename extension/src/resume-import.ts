import { api } from "./api.js";
import type {
  Evidence,
  OriginalResume,
  ResumeSuggestions,
} from "./contracts.js";
import { kinds } from "./contracts.js";
import { byId, button, el, perform, status } from "./ui.js";
import { saveImportedResume } from "./resume-library.js";

type IdentityField = "name" | "email";
const identityLabels: Record<IdentityField, string> = {
  name: "Full name",
  email: "Email",
};

export class ResumeImport {
  private details = byId<HTMLDetailsElement>("resume-import");
  private text = byId<HTMLTextAreaElement>("resume-text");
  private file = byId<HTMLInputElement>("resume-file");
  private inputs = byId("resume-inputs");
  private review = byId("resume-suggestions");

  constructor(
    private readonly current: (key: IdentityField) => string,
    private readonly apply: (
      values: Partial<Record<IdentityField, string>>,
      evidence: Evidence[],
    ) => void,
    private readonly savedVersion: () => Promise<void>,
  ) {
    byId("resume-extract").addEventListener("click", () => {
      void perform("Reading your résumé…", async () => {
        const original = await this.readInput();
        const suggestions = await api.resumeSuggestions(
          original.format === "docx"
            ? { document: original.data }
            : { text: original.data.trim() },
        );
        this.text.value = this.file.value = "";
        this.showReview(suggestions, original);
      });
    });
  }

  reset() {
    this.details.open = false;
    this.text.value = this.file.value = "";
    this.inputs.hidden = false;
    this.review.replaceChildren();
  }

  private async readInput(): Promise<OriginalResume> {
    const text = this.text.value.trim();
    const file = this.file.files?.[0];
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
    const value = file ? await file.text() : this.text.value;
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

  private showReview(suggestions: ResumeSuggestions, original: OriginalResume) {
    const list = el("div", "", "resume-choices");
    const checks: { checked: HTMLInputElement; key: IdentityField }[] = [];
    const entries: { checked: HTMLInputElement; evidence: Evidence }[] = [];
    const choice = (label: string, value: string) => {
      const row = el("label", "", "review-evidence");
      const checked = el("input");
      checked.type = "checkbox";
      checked.checked = true;
      const content = el("span");
      content.append(el("strong", label), el("span", value, "fine"));
      row.append(checked, content);
      list.append(row);
      return checked;
    };
    for (const key of ["name", "email"] as const) {
      if (suggestions[key] && !this.current(key).trim()) {
        checks.push({
          key,
          checked: choice(identityLabels[key], suggestions[key]),
        });
      }
    }
    for (const evidence of suggestions.evidence) {
      entries.push({
        evidence,
        checked: choice(
          evidence.title,
          [
            kinds[evidence.kind],
            evidence.organization,
            evidence.dates,
            evidence.detail,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      });
    }
    this.inputs.hidden = true;
    this.review.replaceChildren(
      el(
        "p",
        list.childElementCount
          ? "Choose what to add to your draft. You can edit entries before saving."
          : "No new profile details were found. Try a different résumé or add entries manually.",
        "fine",
      ),
      list,
    );
    const actions = el("div", "", "actions");
    if (list.childElementCount) {
      actions.append(
        button("Add selected to draft", "primary", () => {
          try {
            const values: Partial<Record<IdentityField, string>> = {};
            for (const { key, checked } of checks) {
              if (checked.checked && !this.current(key).trim())
                values[key] = suggestions[key];
            }
            const evidence = entries
              .filter(({ checked }) => checked.checked)
              .map(({ evidence }) => evidence);
            if (!Object.keys(values).length && !evidence.length) {
              status("Select at least one detail to add.", true);
              return;
            }
            this.apply(values, evidence);
            this.reset();
            status(
              "Added to your draft. Review and save your profile when ready.",
            );
          } catch (error) {
            status(
              error instanceof Error
                ? error.message
                : "Could not add résumé suggestions.",
              true,
            );
          }
        }),
      );
    }
    actions.append(
      button("Discard suggestions", "quiet", () => {
        this.inputs.hidden = false;
        this.review.replaceChildren();
        this.text.focus();
        status();
      }),
    );
    this.review.append(actions);
    if (entries.length) {
      const library = el("div", "", "section fields");
      const label = el("label", "Résumé version name");
      const name = el("input");
      name.maxLength = 80;
      if (original.name !== "ApplyTally-imported-resume.txt")
        name.value = original.name.replace(/\.[^.]+$/, "").slice(0, 80);
      label.append(name);
      const save = button("Save as résumé version", "secondary", () => {
        void perform("Saving résumé version…", async () => {
          const evidence = entries
            .filter(({ checked }) => checked.checked)
            .map(({ evidence }) => evidence);
          await saveImportedResume(name.value, evidence, original);
          this.reset();
          await this.savedVersion();
          status("Résumé version saved in your library.");
        });
      });
      name.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.isComposing) return;
        event.preventDefault();
        save.click();
      });
      library.append(label, save);
      this.review.append(library);
    }
    status();
  }
}
