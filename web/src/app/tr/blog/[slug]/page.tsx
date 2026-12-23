import { PostView, getPostMetadata, getPostStaticParams } from "@/views/PostView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getPostStaticParams("tr");
}

export async function generateMetadata({ params }: PageProps<"/tr/blog/[slug]">) {
  return getPostMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/blog/[slug]">) {
  return <PostView lang="tr" {...await params} />;
}
