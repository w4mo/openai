import { StaticPageView, getStaticPageMetadata } from "@/views/StaticPageView";

export const metadata = getStaticPageMetadata("tr", "methodology");

export default function Page() {
  return <StaticPageView lang="tr" page="methodology" />;
}
