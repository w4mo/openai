import { BlogView, getBlogMetadata, getBlogPageParams } from "@/views/BlogView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getBlogPageParams("tr");
}

export async function generateMetadata({ params }: PageProps<"/tr/blog/page/[n]">) {
  return getBlogMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/blog/page/[n]">) {
  return <BlogView lang="tr" {...await params} />;
}
