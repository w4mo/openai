import { StaticPageView, getStaticPageMetadata } from "@/views/StaticPageView";

export const metadata = getStaticPageMetadata("tr", "corrections");

export default function Page() {
  return <StaticPageView lang="tr" page="corrections" />;
}
