// Set by the extension build: __API_ORIGIN__ from APPLYTALLY_API_BASE and
// __BROWSER__ from the build target.
declare const __API_ORIGIN__: string;
declare const __BROWSER__: "chrome" | "firefox";
export const apiBase = __API_ORIGIN__;
export const browser = __BROWSER__;
