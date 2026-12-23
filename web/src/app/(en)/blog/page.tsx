import { BlogView, getBlogMetadata } from "@/views/BlogView";

export const metadata = getBlogMetadata("en");

export default function Page() {
  return <BlogView lang="en" />;
}
