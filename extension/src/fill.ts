import type {
  Contact,
  FillAction,
  FillField,
  FillResult,
} from "./contracts.js";

// This routine runs in the extension's isolated world. Keep the reviewed nodes
// there so page changes cannot redirect an approval to a replacement control.
export function fillPage(action: FillAction, pageMark: string): FillResult {
  type Entry = {
    node: HTMLInputElement;
    label: string;
    key: keyof ContactValues;
  };
  type ContactValues = Contact & {
    given: string;
    family: string;
    resume: string;
  };
  type Planned = Entry & { value: string };
  type Plan = {
    url: string;
    deadline: number;
    group: HTMLElement | null;
    destination: string;
    entries: Planned[];
    resume: Extract<FillAction, { kind: "review" }>["resume"];
  };
  const world = globalThis as typeof globalThis & {
    applytallyApplicationPlan?: Map<string, Plan>;
    applytallyPage?: string;
  };
  const plans = (world.applytallyApplicationPlan ??= new Map<string, Plan>());
  const failure = (message: string): FillResult => ({ kind: "error", message });
  if (
    window.location.href !== action.url ||
    world.applytallyPage !== pageMark
  ) {
    return failure(
      "The application page changed. Return to the job and check it again.",
    );
  }

  function normalize(value: string): string {
    return value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function inspect(node: HTMLInputElement): Entry | undefined {
    if (
      !node.isConnected ||
      node.matches(":disabled") ||
      node.readOnly ||
      node.value ||
      node.closest('[inert], [aria-hidden="true"], [aria-disabled="true"]') ||
      !node.checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
      }) ||
      node.getBoundingClientRect().width < 2 ||
      node.getBoundingClientRect().height < 2
    ) {
      return;
    }
    const labels = Array.from(node.labels ?? [], (label) =>
      label.innerText.trim(),
    );
    const labelledby = (node.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    const label = (
      node.getAttribute("aria-label") ||
      labelledby.trim() ||
      labels.join(" ")
    ).trim();
    const attributes = [label, node.name, node.id]
      .map(normalize)
      .filter(Boolean);
    const all = attributes.join(" ");
    if (
      /\b(password|passcode|otp|verification|reference|referral|emergency|gender|ethnicity|citizenship|visa|salary|consent|social security|cover letter|privacy|newsletter|subscribe|mailing list|login|log in|sign in|search|confirm)\b/.test(
        all,
      )
    ) {
      return;
    }
    if (node.type === "file") {
      const extensions = node.accept
        .toLowerCase()
        .split(",")
        .map((part) => part.trim());
      if (
        /\b(resume|cv|curriculum vitae)\b/.test(all) &&
        !node.files?.length &&
        (!node.accept.trim() ||
          extensions.some((value) =>
            [
              ".docx",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "application/*",
              "*/*",
            ].includes(value),
          ))
      ) {
        return { node, label: label || "Résumé attachment", key: "resume" };
      }
      return;
    }
    if (!["text", "email", "tel", "url"].includes(node.type)) return;
    const safeFields: Record<string, keyof ContactValues> = {
      "first name": "given",
      firstname: "given",
      "given name": "given",
      "last name": "family",
      lastname: "family",
      "family name": "family",
      surname: "family",
      "full name": "name",
      fullname: "name",
      "legal name": "name",
      "candidate name": "name",
      "applicant name": "name",
      email: "email",
      "email address": "email",
      "e mail": "email",
      "e mail address": "email",
      "personal email": "email",
      phone: "phone",
      "phone number": "phone",
      "mobile phone": "phone",
      "mobile number": "phone",
      telephone: "phone",
      city: "location",
      "current city": "location",
      "current location": "location",
      linkedin: "linkedin",
      "linkedin profile": "linkedin",
      "linkedin profile url": "linkedin",
      "linkedin url": "linkedin",
      "git hub": "github",
      github: "github",
      "github url": "github",
      "github profile": "github",
      "github profile url": "github",
      website: "website",
      "personal website": "website",
      portfolio: "website",
      "portfolio url": "website",
    };
    const auto = node.autocomplete.trim().toLowerCase().split(/\s+/).at(-1);
    const autoMap: Record<string, keyof ContactValues> = {
      name: "name",
      "given-name": "given",
      "family-name": "family",
      email: "email",
      tel: "phone",
      "address-level2": "location",
    };
    if (
      auto &&
      !["on", "off"].includes(auto) &&
      !Object.hasOwn(autoMap, auto) &&
      auto !== "url"
    )
      return;
    const explicit = attributes
      .map((field) => field.replace(/ required$/, ""))
      .find((field) => Object.hasOwn(safeFields, field));
    const key = explicit
      ? safeFields[explicit]
      : auto && Object.hasOwn(autoMap, auto)
        ? autoMap[auto]
        : undefined;
    if (key) return { node, label: label || node.name || key, key };
  }

  function owner(node: HTMLInputElement): HTMLElement | null {
    return node.form ?? node.closest<HTMLElement>('[role="form"]');
  }

  function destination(group: HTMLElement | null): string {
    if (!(group instanceof HTMLFormElement)) return "";
    const action = group.getAttribute("action") || window.location.href;
    const url = URL.parse(action, document.baseURI)?.href ?? action;
    return JSON.stringify([
      url,
      group.getAttribute("method"),
      group.getAttribute("target"),
    ]);
  }

  function current(entry: Planned, plan: Plan): boolean {
    const verified = inspect(entry.node);
    return (
      window.location.href === action.url &&
      !!verified &&
      verified.label === entry.label &&
      verified.key === entry.key &&
      owner(entry.node) === plan.group &&
      destination(plan.group) === plan.destination &&
      (entry.key === "resume" ||
        entry.node.maxLength < 0 ||
        entry.value.length <= entry.node.maxLength)
    );
  }

  if (action.kind === "review") {
    plans.clear();
    const words = action.contact.name.trim().split(/\s+/);
    const values: ContactValues = {
      ...action.contact,
      given: words[0] ?? "",
      family: words.slice(1).join(" "),
      resume: action.resume.name,
    };
    const groups = new Map<HTMLElement | null, Planned[]>();
    for (const node of Array.from(
      document.querySelectorAll<HTMLInputElement>("input"),
    ).slice(0, 700)) {
      const entry = inspect(node);
      if (!entry) continue;
      const value = values[entry.key];
      if (
        !value ||
        (entry.key !== "resume" &&
          node.maxLength >= 0 &&
          value.length > node.maxLength)
      )
        continue;
      const group = owner(node);
      const items = groups.get(group) ?? [];
      items.push({ ...entry, value });
      groups.set(group, items);
    }
    const ranked = [...groups.entries()]
      .map(([group, entries]) => {
        const hint = normalize(
          [
            group?.getAttribute("aria-label"),
            group?.id,
            group?.getAttribute("action"),
          ]
            .filter(Boolean)
            .join(" "),
        );
        const file = entries.some((entry) => entry.key === "resume");
        const application = /\b(application|apply|candidate|applicant)\b/.test(
          hint,
        );
        const unrelated =
          /\b(contact|login|newsletter|subscribe|mailing list|search)\b/.test(
            hint,
          );
        const score =
          unrelated && !application
            ? 0
            : (file ? 8 : 0) + (application ? 4 : 0);
        return { entries, group, score };
      })
      .filter((group) => group.score > 0)
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (!best || ranked[1]?.score === best.score) {
      return failure(
        "Could not identify one application form. You can download the résumé and enter your details manually.",
      );
    }
    const entries = best.entries.filter(
      (entry) =>
        best.entries.filter((other) => other.key === entry.key).length === 1,
    );
    if (!entries.length)
      return failure("The application has no compatible blank fields.");
    const token = crypto.randomUUID();
    plans.set(token, {
      url: action.url,
      deadline: Date.now() + 120000,
      group: best.group,
      destination: destination(best.group),
      entries,
      resume: action.resume,
    });
    setTimeout(() => plans.delete(token), 120000);
    const fields: FillField[] = entries.map(({ label, key, value }) => ({
      label,
      value,
      file: key === "resume",
    }));
    return { kind: "review", token, fields };
  }

  const plan = plans.get(action.token);
  if (action.kind === "approve") plans.delete(action.token);
  if (
    !plan ||
    plan.url !== action.url ||
    Date.now() > plan.deadline ||
    !plan.entries.every((entry) => current(entry, plan))
  ) {
    return failure(
      "The form changed or approval expired. Review autofill again.",
    );
  }
  if (action.kind === "check") return { kind: "ready" };
  const filled: string[] = [];
  const skipped: string[] = [];
  const valueSetter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  // Attach the file last because some application sites upload on change.
  const entries = [...plan.entries].sort(
    (a, b) => Number(a.key === "resume") - Number(b.key === "resume"),
  );
  for (const entry of entries) {
    if (!current(entry, plan)) {
      skipped.push(entry.label);
      continue;
    }
    try {
      if (entry.key === "resume") {
        const file = new File(
          [
            Uint8Array.from(atob(plan.resume.base64), (char) =>
              char.charCodeAt(0),
            ),
          ],
          plan.resume.name,
          { type: plan.resume.mime },
        );
        const transfer = new DataTransfer();
        transfer.items.add(file);
        entry.node.files = transfer.files;
        if (!entry.node.files.length) throw new Error();
      } else {
        valueSetter?.call(entry.node, entry.value);
        if (entry.node.value !== entry.value || !entry.node.validity.valid) {
          valueSetter?.call(entry.node, "");
          throw new Error();
        }
      }
      entry.node.dispatchEvent(
        new Event("input", { bubbles: true, composed: true }),
      );
      entry.node.dispatchEvent(
        new Event("change", { bubbles: true, composed: true }),
      );
      const applied =
        entry.key === "resume"
          ? !!entry.node.files?.length
          : entry.node.value === entry.value;
      (applied ? filled : skipped).push(entry.label);
    } catch {
      skipped.push(entry.label);
    }
  }
  return { kind: "filled", filled, skipped };
}
