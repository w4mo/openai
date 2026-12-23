import { StaticPageView, getStaticPageMetadata } from "@/views/StaticPageView";

export const metadata = getStaticPageMetadata("en", "corrections");

export default function Page() {
  return <StaticPageView lang="en" page="corrections" />;
}
