import { BlogView, getBlogMetadata, getBlogPageParams } from "@/views/BlogView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getBlogPageParams("en");
}

export async function generateMetadata({ params }: PageProps<"/blog/page/[n]">) {
  return getBlogMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/blog/page/[n]">) {
  return <BlogView lang="en" {...await params} />;
}
