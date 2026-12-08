import type { Capture } from "./contracts.js";

// Chrome serializes this function into the active tab. It must be self-contained.
export function capturePage(): Capture {
  type ObjectData = Record<string, unknown>;
  const object = (value: unknown): ObjectData | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as ObjectData)
      : undefined;
  const text = (value: unknown, max = 180): string =>
    typeof value === "string"
      ? value.replace(/\s+/g, " ").trim().slice(0, max)
      : "";
  const heading = Array.from(document.querySelectorAll<HTMLElement>("h1")).find(
    (node) =>
      node.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
  );
  const title = text(heading?.innerText) || text(document.title);
  const postings: ObjectData[] = [];
  let visits = 0;
  const find = (value: unknown, depth = 0) => {
    if (depth > 8 || ++visits > 300) return;
    if (Array.isArray(value)) {
      for (const entry of value.slice(0, 80)) find(entry, depth + 1);
      return;
    }
    const node = object(value);
    if (!node) return;
    const types = Array.isArray(node["@type"])
      ? node["@type"]
      : [node["@type"]];
    if (
      types.some(
        (type) => typeof type === "string" && /(^|\/)JobPosting$/.test(type),
      )
    ) {
      postings.push(node);
    }
    if (node["@graph"]) find(node["@graph"], depth + 1);
  };
  for (const script of Array.from(
    document.querySelectorAll('script[type="application/ld+json"]'),
  ).slice(0, 16)) {
    const value = script.textContent;
    if (!value || value.length > 150000) continue;
    try {
      find(JSON.parse(value));
    } catch {
      // Broken structured data is common outside the main posting.
    }
  }
  const posting =
    postings.length === 1
      ? postings[0]
      : postings.find(
          (item) => text(item.title).toLowerCase() === title.toLowerCase(),
        );
  const organization = text(object(posting?.hiringOrganization)?.name);
  const locations = Array.isArray(posting?.jobLocation)
    ? posting.jobLocation
    : [posting?.jobLocation];
  const location = locations
    .slice(0, 3)
    .map((item) => {
      const address = object(object(item)?.address);
      return typeof object(item)?.address === "string"
        ? text(object(item)?.address, 100)
        : [
            address?.addressLocality,
            address?.addressRegion,
            address?.addressCountry,
          ]
            .map((part) => text(part, 45))
            .filter(Boolean)
            .join(", ");
    })
    .filter(Boolean)
    .join(" · ");
  const remote = posting?.jobLocationType === "TELECOMMUTE" ? "Remote" : "";
  // DOMParser builds an inert document: no scripts run and nothing loads.
  let description: Document | undefined;
  if (typeof posting?.description === "string") {
    try {
      description = new DOMParser().parseFromString(
        posting.description
          .slice(0, 40000)
          .replace(/<\/(p|li|div|h[1-6])>|<br\s*\/?>/gi, "$&\n"),
        "text/html",
      );
      description.body
        .querySelectorAll(
          "script,style,form,template,nav,input,[hidden],[aria-hidden=true]",
        )
        .forEach((node) => node.remove());
    } catch {
      // Sites with stricter Trusted Types policies can still use visible text.
    }
  }
  let body = description?.body.textContent?.trim() ?? "";
  if (body.length < 100) {
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[itemprop="description"], #job-description, .job-description, [data-testid="job-description"], main, [role="main"], article',
      ),
    );
    const visible = (node: HTMLElement) =>
      node.checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
      }) &&
      !node.closest(
        "form, header, nav, footer, aside, script, style, label, button, select, textarea, [contenteditable], [hidden], [aria-hidden=true]",
      );
    const scope =
      candidates.find(
        (node) =>
          visible(node) &&
          node.matches(
            '[itemprop="description"], #job-description, .job-description, [data-testid="job-description"]',
          ),
      ) ??
      candidates.find(visible) ??
      document.body;
    if (scope) {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      const parts: string[] = [];
      let size = 0;
      for (let i = 0; i < 4500; i++) {
        const node = walker.nextNode();
        if (!node) break;
        const parent = node.parentElement;
        const value = node.textContent?.trim();
        if (!value || !parent || !visible(parent)) continue;
        parts.push(value);
        size += value.length;
        if (size > 26000) break;
      }
      body = parts.join("\n");
    }
  }
  const cleaned = body.replace(/[\u0000]/g, "").trim();
  const bytes = new TextEncoder().encode(cleaned);
  const bounded = new TextDecoder().decode(bytes.subarray(0, 24200));
  const jobTitle = text(posting?.title) || title;
  // Pages cannot read the isolated world, so this value identifies the
  // document across injections in browsers without document IDs.
  const world = globalThis as typeof globalThis & { applytallyPage?: string };
  return {
    url: window.location.href,
    pageMark: (world.applytallyPage ??= crypto.randomUUID()),
    posting: {
      title: jobTitle,
      organization,
      location: text(location || remote, 160),
      text: bounded
        ? [jobTitle, organization, location || remote, bounded]
            .filter(Boolean)
            .join("\n")
        : "",
    },
  };
}
