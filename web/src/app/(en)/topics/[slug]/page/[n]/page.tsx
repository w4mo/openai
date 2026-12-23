import { TopicView, getTopicMetadata, getTopicPageParams } from "@/views/TopicView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getTopicPageParams("en");
}

export async function generateMetadata({ params }: PageProps<"/topics/[slug]/page/[n]">) {
  return getTopicMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/topics/[slug]/page/[n]">) {
  return <TopicView lang="en" {...await params} />;
}
