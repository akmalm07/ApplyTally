import { api } from "./api.js";
import type { Evidence, ResumeSuggestions } from "./contracts.js";
import { kinds } from "./contracts.js";
import { byId, button, el, perform, status } from "./ui.js";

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
  ) {
    byId("resume-extract").addEventListener("click", () => {
      void perform("Reading your résumé…", async () => {
        const suggestions = await api.resumeSuggestions(await this.readInput());
        this.text.value = this.file.value = "";
        this.showReview(suggestions);
      });
    });
  }

  reset() {
    this.details.open = false;
    this.text.value = this.file.value = "";
    this.inputs.hidden = false;
    this.review.replaceChildren();
  }

  private async readInput(): Promise<{ text: string } | { document: string }> {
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
      return { document: btoa(binary) };
    }
    if (file && (!/\.txt$/i.test(file.name) || file.size > 28000)) {
      throw new Error("Choose a Word or plain text résumé.");
    }
    const value = (file ? await file.text() : text).trim();
    if (value.length < 30 || new TextEncoder().encode(value).length > 28000) {
      throw new Error("Paste or choose readable résumé text under 28 KB.");
    }
    return { text: value };
  }

  private showReview(suggestions: ResumeSuggestions) {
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
    status();
  }
}
