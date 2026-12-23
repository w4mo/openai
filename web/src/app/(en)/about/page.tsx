import { StaticPageView, getStaticPageMetadata } from "@/views/StaticPageView";

export const metadata = getStaticPageMetadata("en", "about");

export default function Page() {
  return <StaticPageView lang="en" page="about" />;
}
