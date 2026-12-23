import { StaticPageView, getStaticPageMetadata } from "@/views/StaticPageView";

export const metadata = getStaticPageMetadata("tr", "about");

export default function Page() {
  return <StaticPageView lang="tr" page="about" />;
}
