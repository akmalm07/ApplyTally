import { hydrateRoot } from "react-dom/client";
import { isPage, SiteDocument } from "./document.js";

const page = document.documentElement.dataset.page;
const bundle = document
  .querySelector<HTMLScriptElement>("script[data-site]")
  ?.getAttribute("src");
if (isPage(page) && bundle)
  hydrateRoot(document, <SiteDocument page={page} bundle={bundle} />);
