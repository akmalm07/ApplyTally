import type {
  ApplicationProgress,
  FillAction,
  FillResult,
  FormScan,
  FormTarget,
  Review,
} from "./contracts.js";
import { fillPage } from "./fill.js";

export const changedPage =
  "This job page changed. Check fit again from the tab where you want to apply.";

export async function activePage(): Promise<chrome.tabs.Tab> {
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

/** What the active tab offers to fill, across the page and its frames. */
export interface PageForms {
  best?: { target: FormTarget; scan: FormScan };
  /** Two forms look equally like the application. */
  ambiguous: boolean;
  /** Sites whose frames ApplyTally may not read until the applicant allows it. */
  blocked: string[];
  /** The tab still shows the job page that was checked. */
  sameDocument: boolean;
  host: string;
}

/**
 * Scans every frame ApplyTally may read in the review's tab. Frames from other
 * sites need the applicant to grant access first; they are listed instead.
 */
export async function scanForms(
  review: Review,
  continuing: boolean,
): Promise<PageForms> {
  const tab = await activePage();
  if (tab.id !== review.target.tabId) throw new Error(changedPage);
  let results: chrome.scripting.InjectionResult<FillResult>[];
  try {
    results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: fillPage,
      args: [{ kind: "scan", continuing }, ""],
      world: "ISOLATED",
    });
  } catch {
    throw new Error(
      "Could not read this tab. Reopen ApplyTally from the toolbar on the application page.",
    );
  }
  const scans = results.flatMap((output) =>
    output.result?.kind === "scan"
      ? [
          {
            scan: output.result,
            frameId: output.frameId,
            documentId: output.documentId,
          },
        ]
      : [],
  );
  const top = scans.find((entry) => entry.frameId === 0);
  if (!top || top.scan.url !== tab.url) throw new Error(changedPage);
  const readable = new Set(
    scans.map((entry) => URL.parse(entry.scan.url)?.origin),
  );
  const blocked = [
    ...new Set(scans.flatMap((entry) => entry.scan.frames)),
  ].filter((origin) => !readable.has(origin) && origin.startsWith("https://"));
  const ranked = scans
    .filter((entry) => entry.scan.score > 0)
    .sort((a, b) => b.scan.score - a.scan.score);
  const best = ranked[0];
  return {
    best: best && {
      scan: best.scan,
      target: {
        tabId: tab.id!,
        frameId: best.frameId,
        ...(best.documentId && { documentId: best.documentId }),
        pageMark: best.scan.pageMark,
        url: best.scan.url,
        topUrl: tab.url!,
      },
    },
    ambiguous:
      !!best &&
      (best.scan.ambiguous || ranked[1]?.scan.score === best.scan.score),
    blocked,
    sameDocument: top.scan.pageMark === review.target.pageMark,
    host: new URL(tab.url!).hostname,
  };
}

/** Runs one fill step in the document that holds the reviewed form. */
export async function applyToForm(
  target: FormTarget,
  action: FillAction,
): Promise<FillResult> {
  const tab = await activePage();
  if (tab.id !== target.tabId || tab.url !== target.topUrl)
    throw new Error(changedPage);
  let result: FillResult | undefined;
  try {
    [result] = (
      await chrome.scripting.executeScript({
        target: target.documentId
          ? { tabId: target.tabId, documentIds: [target.documentId] }
          : { tabId: target.tabId, frameIds: [target.frameId] },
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

/** Asks for access to frames from other sites; call it from a click. */
export function allowFrames(origins: string[]): Promise<boolean> {
  return chrome.permissions.request({
    origins: origins.map((origin) => `${origin}/*`),
  });
}

export async function loadProgress(
  review: Review,
): Promise<ApplicationProgress | undefined> {
  const { application } = await chrome.storage.session.get<{
    application?: ApplicationProgress;
  }>("application");
  return application?.review === review.target.pageMark &&
    application.tabId === review.target.tabId
    ? application
    : undefined;
}

export async function saveProgress(progress: ApplicationProgress) {
  await chrome.storage.session.set({ application: progress });
}
