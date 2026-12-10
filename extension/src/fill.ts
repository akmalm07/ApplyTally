import type {
  Contact,
  CoverLetterFill,
  FillAction,
  FillField,
  FillResult,
  FormScan,
  ResumeFile,
} from "./contracts.js";

// This routine runs in the extension's isolated world of one document: the
// page or a frame inside it. Keep the reviewed nodes there so page changes
// cannot redirect an approval to a replacement control. It must be
// self-contained because the browser serializes it into the page.
export function fillPage(action: FillAction, pageMark: string): FillResult {
  type Control = HTMLInputElement | HTMLTextAreaElement;
  type Key = keyof Contact | "given" | "family" | "resume" | "cover" | "letter";
  type Entry = { node: Control; label: string; key: Key };
  type Planned = Entry & { value: string };
  type Plan = {
    url: string;
    deadline: number;
    group: HTMLElement | null;
    destination: string;
    entries: Planned[];
    resume: ResumeFile;
    coverLetter?: CoverLetterFill;
  };
  type Group = { group: HTMLElement | null; entries: Entry[]; score: number };
  const world = globalThis as typeof globalThis & {
    applytallyApplicationPlan?: Map<string, Plan>;
    applytallyPage?: string;
  };
  const plans = (world.applytallyApplicationPlan ??= new Map<string, Plan>());
  const failure = (message: string): FillResult => ({ kind: "error", message });
  if (action.kind === "scan") {
    world.applytallyPage ??= crypto.randomUUID();
  } else if (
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

  // Open shadow roots are public. Closed ones are reachable only through the
  // extension APIs, which exist in the isolated world.
  function shadowOf(element: Element): ShadowRoot | null {
    try {
      const extensionDom = (
        globalThis as typeof globalThis & {
          chrome?: { dom?: { openOrClosedShadowRoot?(e: Element): unknown } };
        }
      ).chrome?.dom;
      // Firefox exposes the root as a property of the element in extensions.
      const firefox = (
        element as Element & { openOrClosedShadowRoot?: unknown }
      ).openOrClosedShadowRoot;
      const root =
        element.shadowRoot ??
        (extensionDom?.openOrClosedShadowRoot
          ? extensionDom.openOrClosedShadowRoot(element)
          : firefox);
      return root instanceof ShadowRoot ? root : null;
    } catch {
      return null;
    }
  }

  function collect() {
    const controls: Control[] = [];
    const frames: HTMLIFrameElement[] = [];
    let visited = 0;
    const walk = (root: Document | ShadowRoot, depth: number) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (
        let node = walker.nextNode() as Element | null;
        node && visited < 40000;
        node = walker.nextNode() as Element | null
      ) {
        visited++;
        if (node.localName === "input" || node.localName === "textarea") {
          if (controls.length < 700) controls.push(node as Control);
        } else if (node.localName === "iframe") {
          frames.push(node as HTMLIFrameElement);
        }
        const shadow = depth < 8 ? shadowOf(node) : null;
        if (shadow) walk(shadow, depth + 1);
      }
    };
    walk(document, 0);
    return { controls, frames };
  }

  function shown(node: Element): boolean {
    const box = node.getBoundingClientRect();
    return (
      node.checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
      }) &&
      box.width >= 2 &&
      box.height >= 2
    );
  }

  // closest() that continues from a shadow root to its host.
  function composedClosest(node: Element, selector: string): Element | null {
    let current: Element | null = node;
    while (current) {
      const found = current.closest(selector);
      if (found) return found;
      const root = current.getRootNode();
      current = root instanceof ShadowRoot ? root.host : null;
    }
    return null;
  }

  const blocked =
    /\b(password|passcode|otp|verification|reference|referral|referrer|emergency|manager|supervisor|guardian|parent|spouse|recruiter|gender|ethnicity|race|disability|veteran|citizenship|visa|sponsorship|authori[sz]ation|authori[sz]ed|salary|compensation|consent|social security|ssn|date of birth|birth|age|privacy|newsletter|subscribe|mailing list|login|log in|sign in|search|confirm|coupon|promo|preferred|desired|expected|willing|relocate|relocation)\b/;
  const coverWords =
    /\b(cover(ing)? letter|motivation(al)? letter|letter of motivation)\b/;
  const resumeWords = /\b(resume|cv|curriculum vitae)\b/;
  // Label wording maps to profile details. Field names and IDs may carry a
  // prefix such as "candidate first name", so those match by ending.
  const safeFields: Record<string, Key> = {
    "first name": "given",
    firstname: "given",
    fname: "given",
    "given name": "given",
    "legal first name": "given",
    "last name": "family",
    lastname: "family",
    lname: "family",
    "family name": "family",
    "legal last name": "family",
    surname: "family",
    name: "name",
    "full name": "name",
    fullname: "name",
    "legal name": "name",
    "full legal name": "name",
    "candidate name": "name",
    "applicant name": "name",
    "your name": "name",
    email: "email",
    "email address": "email",
    "e mail": "email",
    "e mail address": "email",
    "personal email": "email",
    phone: "phone",
    "phone number": "phone",
    "mobile phone": "phone",
    "mobile number": "phone",
    "cell phone": "phone",
    mobile: "phone",
    telephone: "phone",
    city: "location",
    town: "location",
    "current city": "location",
    "city of residence": "location",
    location: "location",
    "current location": "location",
    "location city": "location",
    "where are you located": "location",
    linkedin: "linkedin",
    "linked in": "linkedin",
    "linkedin profile": "linkedin",
    "linkedin profile url": "linkedin",
    "linkedin url": "linkedin",
    "linkedin link": "linkedin",
    "git hub": "github",
    github: "github",
    "github url": "github",
    "github link": "github",
    "github profile": "github",
    "github profile url": "github",
    website: "website",
    "website url": "website",
    "personal website": "website",
    "personal site": "website",
    portfolio: "website",
    "portfolio url": "website",
    "portfolio link": "website",
    "portfolio website": "website",
  };
  const autoMap: Record<string, Key> = {
    name: "name",
    "given-name": "given",
    "family-name": "family",
    email: "email",
    tel: "phone",
    "tel-national": "phone",
    "address-level2": "location",
  };
  const documentTypes: Record<string, string[]> = {
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [
      ".docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/*",
      "*/*",
    ],
    "application/pdf": [".pdf", "application/pdf", "application/*", "*/*"],
  };
  /** Whether a file input takes a document of this type. */
  function takes(input: HTMLInputElement, mime: string): boolean {
    if (!input.accept.trim()) return true;
    const accepted = documentTypes[mime] ?? [];
    return input.accept
      .toLowerCase()
      .split(",")
      .some((part) => accepted.includes(part.trim()));
  }
  /** The version of a document, PDF or Word, that an upload field takes. */
  function pick(
    node: Control,
    file: ResumeFile | undefined,
  ): ResumeFile | undefined {
    for (const option of [file, file?.alternate]) {
      if (option && takes(node as HTMLInputElement, option.mime)) return option;
    }
  }

  function labelOf(node: Control): string {
    const root = node.getRootNode() as Document | ShadowRoot;
    const labels = Array.from(node.labels ?? [], (label) =>
      label.innerText.trim(),
    );
    const labelledby = (node.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => root.getElementById(id)?.textContent ?? "")
      .join(" ");
    return (
      node.getAttribute("aria-label") ||
      labelledby.trim() ||
      labels.join(" ")
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 160);
  }

  function inspect(node: Control): Entry | undefined {
    if (
      !node.isConnected ||
      node.matches(":disabled") ||
      node.readOnly ||
      node.value ||
      composedClosest(
        node,
        '[inert], [aria-hidden="true"], [aria-disabled="true"]',
      ) ||
      !(
        shown(node) ||
        // Sites often hide the file input behind a styled button or label.
        ((node as HTMLInputElement).type === "file" &&
          [node.labels?.[0], node.parentElement].some(
            (element) => element && shown(element),
          ))
      )
    ) {
      return;
    }
    const label = labelOf(node);
    const placeholder = node.getAttribute("placeholder") ?? "";
    const attributes = [label, placeholder, node.name, node.id]
      .map(normalize)
      .filter(Boolean);
    const all = attributes.join(" ");
    const shownLabel = label || placeholder.trim().slice(0, 160);
    const cover = coverWords.test(all);
    if (blocked.test(all) && !cover) return;
    if (node instanceof HTMLTextAreaElement || node.localName === "textarea") {
      return cover
        ? { node, label: shownLabel || "Cover letter", key: "letter" }
        : undefined;
    }
    const input = node as HTMLInputElement;
    if (input.type === "file") {
      const takesDocument = Object.keys(documentTypes).some((mime) =>
        takes(input, mime),
      );
      if (input.files?.length || !takesDocument) return;
      if (cover)
        return { node, label: shownLabel || "Cover letter", key: "cover" };
      if (resumeWords.test(all))
        return { node, label: shownLabel || "Résumé", key: "resume" };
      return;
    }
    if (cover || !["text", "email", "tel", "url", ""].includes(input.type))
      return;
    const auto = input.autocomplete.trim().toLowerCase().split(/\s+/).at(-1);
    if (
      auto &&
      !["on", "off"].includes(auto) &&
      !Object.hasOwn(autoMap, auto) &&
      auto !== "url"
    )
      return;
    const cleaned = (value: string) =>
      value
        .replace(/^(please )?(enter )?(your )/, "")
        .replace(/ (required|optional|please|here)$/, "")
        .trim();
    const fromLabel = [label, placeholder]
      .map((value) => cleaned(normalize(value)))
      .find((value) => Object.hasOwn(safeFields, value));
    const fromName = [node.name, node.id]
      .map((value) => cleaned(normalize(value)))
      .filter(Boolean)
      .flatMap((value) =>
        Object.keys(safeFields).filter(
          (field) =>
            field !== "name" &&
            field.length > 4 &&
            (value === field || value.endsWith(` ${field}`)),
        ),
      )
      .sort((a, b) => b.length - a.length)[0];
    const match = fromLabel ?? fromName;
    const key = match
      ? safeFields[match]
      : auto && Object.hasOwn(autoMap, auto)
        ? autoMap[auto]
        : undefined;
    if (key) return { node, label: shownLabel || node.name || key, key };
  }

  function owner(node: Control): HTMLElement | null {
    return (
      node.form ??
      (composedClosest(node, 'form, [role="form"]') as HTMLElement | null)
    );
  }

  function destination(group: HTMLElement | null): string {
    if (!(group instanceof HTMLFormElement)) return "";
    const target = group.getAttribute("action") || window.location.href;
    const url = URL.parse(target, document.baseURI)?.href ?? target;
    return JSON.stringify([
      url,
      group.getAttribute("method"),
      group.getAttribute("target"),
    ]);
  }

  // Groups usable fields by form and scores each as the application.
  function rank(continuing: boolean) {
    const { controls, frames } = collect();
    const groups = new Map<HTMLElement | null, Entry[]>();
    for (const node of controls) {
      const entry = inspect(node);
      if (!entry) continue;
      const group = owner(node);
      groups.set(group, [...(groups.get(group) ?? []), entry]);
    }
    const page = normalize(window.location.pathname);
    const ranked: Group[] = [...groups.entries()]
      .map(([group, entries]) => {
        const hint = normalize(
          [
            group?.getAttribute("aria-label"),
            group?.id,
            group?.getAttribute("name"),
            group?.getAttribute("action"),
          ]
            .filter(Boolean)
            .join(" "),
        );
        const file = entries.some((entry) => entry.key === "resume");
        const cover = entries.some(
          (entry) => entry.key === "cover" || entry.key === "letter",
        );
        const contact = entries.filter(
          (entry) => !["resume", "cover", "letter"].includes(entry.key),
        ).length;
        const application =
          /\b(application|applications|apply|candidate|applicant)\b/.test(hint);
        const unrelated =
          /\b(contact|login|newsletter|subscribe|mailing list|search|feedback|support)\b/.test(
            hint,
          );
        const applyPage = /\b(apply|application|candidate)\b/.test(page);
        const score =
          unrelated && !application
            ? 0
            : (file ? 8 : 0) +
              (application ? 4 : 0) +
              (cover ? 4 : 0) +
              (applyPage && contact >= 3 ? 2 : 0) +
              // A later step of an application has its own fields without the
              // first step's résumé upload.
              (continuing && entries.length ? 1 : 0);
        return { entries, group, score };
      })
      .filter((group) => group.score > 0)
      .sort((a, b) => b.score - a.score);
    const origins = new Set<string>();
    for (const frame of frames) {
      const source = URL.parse(frame.src, document.baseURI);
      if (
        source &&
        ["https:", "http:"].includes(source.protocol) &&
        source.origin !== window.location.origin &&
        shown(frame)
      )
        origins.add(source.origin);
    }
    return {
      best: ranked[0],
      ambiguous: !!ranked[1] && ranked[1].score === ranked[0]?.score,
      frames: [...origins].slice(0, 8),
    };
  }

  // Keeps one field per detail; two fields asking for the same detail are
  // left for the applicant.
  function unique<T extends Entry>(entries: T[]): T[] {
    return entries.filter(
      (entry) =>
        entries.filter((other) => other.key === entry.key).length === 1,
    );
  }

  if (action.kind === "scan") {
    const { best, ambiguous, frames } = rank(action.continuing);
    const entries = best ? unique(best.entries) : [];
    const scan: FormScan = {
      kind: "scan",
      url: window.location.href,
      pageMark: world.applytallyPage!,
      score: best?.score ?? 0,
      fields: entries
        .filter((entry) => !["resume", "cover", "letter"].includes(entry.key))
        .map((entry) => entry.label),
      resume: entries.some((entry) => entry.key === "resume"),
      cover: entries.some((entry) => entry.key === "cover")
        ? "file"
        : entries.some((entry) => entry.key === "letter")
          ? "text"
          : "",
      ambiguous,
      frames,
    };
    return scan;
  }

  function current(entry: Planned, plan: Plan): boolean {
    const verified = inspect(entry.node);
    const limited =
      entry.key === "resume" ||
      entry.key === "cover" ||
      entry.node.maxLength < 0 ||
      entry.value.length <= entry.node.maxLength;
    return (
      window.location.href === plan.url &&
      !!verified &&
      verified.label === entry.label &&
      verified.key === entry.key &&
      owner(entry.node) === plan.group &&
      destination(plan.group) === plan.destination &&
      limited
    );
  }

  if (action.kind === "review") {
    plans.clear();
    const words = action.contact.name.trim().split(/\s+/);
    const values: Record<Key, string> = {
      ...action.contact,
      given: words[0] ?? "",
      family: words.slice(1).join(" "),
      resume: action.resume.name,
      cover: action.coverLetter?.file.name ?? "",
      letter: action.coverLetter?.text ?? "",
    };
    const { best, ambiguous } = rank(action.continuing);
    if (!best || ambiguous) {
      return failure(
        "Could not identify one application form. You can download the résumé and enter your details manually.",
      );
    }
    const entries = unique(best.entries)
      .map((entry) => ({
        ...entry,
        value:
          entry.key === "resume" || entry.key === "cover"
            ? (pick(
                entry.node,
                entry.key === "resume"
                  ? action.resume
                  : action.coverLetter?.file,
              )?.name ?? "")
            : values[entry.key],
      }))
      .filter(
        (entry) =>
          entry.value &&
          (entry.key === "resume" ||
            entry.key === "cover" ||
            entry.node.maxLength < 0 ||
            entry.value.length <= entry.node.maxLength),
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
      coverLetter: action.coverLetter,
    });
    setTimeout(() => plans.delete(token), 120000);
    const fields: FillField[] = entries.map(({ label, key, value }) => ({
      label,
      key,
      value:
        key === "letter" && value.length > 90
          ? `${value.slice(0, 90).trimEnd()}…`
          : value,
      file: key === "resume" || key === "cover",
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
  const setters = {
    input: Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
      ?.set,
    textarea: Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set,
  };
  const upload = (file: ResumeFile) =>
    new File(
      [Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0))],
      file.name,
      { type: file.mime },
    );
  // Attach files last because some application sites upload on change.
  const entries = [...plan.entries].sort(
    (a, b) =>
      Number(a.key === "resume" || a.key === "cover") -
      Number(b.key === "resume" || b.key === "cover"),
  );
  for (const entry of entries) {
    if (!current(entry, plan)) {
      skipped.push(entry.label);
      continue;
    }
    const file = entry.key === "resume" || entry.key === "cover";
    try {
      if (file) {
        const node = entry.node as HTMLInputElement;
        const source = pick(
          node,
          entry.key === "resume" ? plan.resume : plan.coverLetter?.file,
        );
        if (!source) throw new Error();
        const transfer = new DataTransfer();
        transfer.items.add(upload(source));
        node.files = transfer.files;
        if (!node.files.length) throw new Error();
      } else {
        const setter =
          entry.node.localName === "textarea"
            ? setters.textarea
            : setters.input;
        setter?.call(entry.node, entry.value);
        if (entry.node.value !== entry.value || !entry.node.validity.valid) {
          setter?.call(entry.node, "");
          throw new Error();
        }
      }
      entry.node.dispatchEvent(
        new Event("input", { bubbles: true, composed: true }),
      );
      entry.node.dispatchEvent(
        new Event("change", { bubbles: true, composed: true }),
      );
      const applied = file
        ? !!(entry.node as HTMLInputElement).files?.length
        : entry.node.value === entry.value;
      (applied ? filled : skipped).push(entry.label);
    } catch {
      skipped.push(entry.label);
    }
  }
  return { kind: "filled", filled, skipped };
}
