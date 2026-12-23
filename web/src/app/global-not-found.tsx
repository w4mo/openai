import { getNotFoundMetadata, NotFoundView } from "@/views/NotFoundView";
import { fontClassName } from "./_shared/fonts";
import { RootDocument } from "./_shared/RootDocument";

/*
 * The exported `out/404.html`, served by the static host for every unknown URL
 * in both languages. A static export has no request-time logic, so one file
 * must serve `/x` and `/tr/x` alike: it is English (`<html lang="en">`) with a
 * short Turkish block (`lang="tr"`) linking to the Turkish home page.
 */
export const metadata = getNotFoundMetadata("en");

export default function GlobalNotFound() {
  return (
    <RootDocument lang="en" fontClassName={fontClassName}>
      <NotFoundView lang="en" alsoIn="tr" />
    </RootDocument>
  );
}
