import { renderToString } from "react-dom/server";
import { SiteDocument, sitePages } from "./document.js";

export function renderPages(bundle: string) {
  return sitePages.map(({ id, file }) => ({
    file,
    html:
      "<!doctype html>" +
      renderToString(<SiteDocument page={id} bundle={bundle} />) +
      "\n",
  }));
}
