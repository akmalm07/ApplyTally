import { useEffect, useState, type ReactNode } from "react";

export const chromeWebStoreUrl =
  "https://chromewebstore.google.com/detail/applytally/fijmokfpcgcjopifjehpaagodchbogbj";
/** Set to the Firefox Add-ons listing once Mozilla approves the add-on. */
export const firefoxAddonUrl = "";

export type BrowserKind =
  "chrome" | "edge" | "brave" | "opera" | "vivaldi" | "firefox" | "other";

export const browserNames: Record<BrowserKind, string> = {
  chrome: "Chrome",
  edge: "Edge",
  brave: "Brave",
  opera: "Opera",
  vivaldi: "Vivaldi",
  firefox: "Firefox",
  other: "your browser",
};

/** Browsers that can install ApplyTally, in the order the install page lists them. */
export const supported: BrowserKind[] = [
  "chrome",
  "edge",
  "brave",
  "opera",
  "vivaldi",
  "firefox",
];

/** Reads the visitor's browser. Phones and Safari cannot run the extension. */
export function detectBrowser(): BrowserKind {
  const agent = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(agent)) return "other";
  if (/Firefox\//.test(agent)) return "firefox";
  if (/Edg\//.test(agent)) return "edge";
  if (/OPR\//.test(agent)) return "opera";
  if (/Vivaldi/.test(agent)) return "vivaldi";
  if ("brave" in navigator) return "brave";
  if (/Chrome\//.test(agent)) return "chrome";
  return "other";
}

/**
 * The visitor's browser after hydration. Pages are pre-rendered for Chrome,
 * so the first paint matches the server HTML and then adapts.
 */
export function useBrowser(): BrowserKind {
  const [browser, setBrowser] = useState<BrowserKind>("chrome");
  useEffect(() => setBrowser(detectBrowser()), []);
  return browser;
}

/** Chrome installs straight from the store; others read their steps first. */
export function installHref(browser: BrowserKind): string {
  if (browser === "chrome") return chromeWebStoreUrl;
  if (browser === "firefox") return firefoxAddonUrl || "/install/#firefox";
  return `/install/#${browser === "other" ? "browsers" : browser}`;
}

export function AddButton({
  className = "stamp",
  long = false,
  children,
}: {
  className?: string;
  /** "Add ApplyTally to Edge" instead of "Add to Edge". */
  long?: boolean;
  children?: ReactNode;
}) {
  const browser = useBrowser();
  const label =
    browser === "other"
      ? "Get ApplyTally"
      : `Add ${long ? "ApplyTally " : ""}to ${browserNames[browser]}`;
  return (
    <a className={className} href={installHref(browser)}>
      {label}
      {children}
    </a>
  );
}
