import type { Metadata } from "next";
import { NOINDEX_ROBOTS } from "@/views/shared/metadata";
import { getNotFoundMetadata, NotFoundView } from "@/views/NotFoundView";

/*
 * Source of the exported Turkish 404 document, `out/tr/404.html`, which nginx
 * (deploy/nginx/default.conf.template) serves for unknown URLs under /tr/.
 * A static export emits only one 404 (`app/global-not-found.tsx` ->
 * `out/404.html`), so this renders the Turkish not-found view as an ordinary
 * page inside the Turkish root layout (`<html lang="tr">`), and `postbuild`
 * (scripts/finalize-404.mjs) moves `out/tr/404/index.html` to `out/tr/404.html`
 * and deletes the route's directory, so `/tr/404/` is never a 200 URL.
 * Not a 404 response at render time, so `noindex` is set here explicitly.
 */
export const metadata: Metadata = { ...getNotFoundMetadata("tr"), robots: NOINDEX_ROBOTS };

export default function Page() {
  return <NotFoundView lang="tr" />;
}
