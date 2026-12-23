import { BlogView, getBlogMetadata } from "@/views/BlogView";

export const metadata = getBlogMetadata("tr");

export default function Page() {
  return <BlogView lang="tr" />;
}
