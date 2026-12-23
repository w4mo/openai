import { StaticPageView, getStaticPageMetadata } from "@/views/StaticPageView";

export const metadata = getStaticPageMetadata("en", "methodology");

export default function Page() {
  return <StaticPageView lang="en" page="methodology" />;
}
