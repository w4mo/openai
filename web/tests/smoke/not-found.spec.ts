/**
 * Suite A, 404 documents: English (out/404.html) for unknown URLs, Turkish
 * (out/tr/404.html) for unknown URLs under /tr/, as nginx serves them.
 */
import { getDictionary } from "@/lib/i18n";
import { defineNotFoundChecks } from "../support/site";
import { ORIGIN, OUT_DIR } from "./site";

const texts = {
  en: getDictionary("en").pages.notFound,
  tr: getDictionary("tr").pages.notFound,
};

defineNotFoundChecks({ label: "site", origin: ORIGIN, outDir: OUT_DIR, texts });
