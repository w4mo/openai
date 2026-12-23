import { PostView, getPostMetadata, getPostStaticParams } from "@/views/PostView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getPostStaticParams("en");
}

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">) {
  return getPostMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/blog/[slug]">) {
  return <PostView lang="en" {...await params} />;
}
