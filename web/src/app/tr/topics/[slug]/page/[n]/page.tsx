import { TopicView, getTopicMetadata, getTopicPageParams } from "@/views/TopicView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getTopicPageParams("tr");
}

export async function generateMetadata({ params }: PageProps<"/tr/topics/[slug]/page/[n]">) {
  return getTopicMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/topics/[slug]/page/[n]">) {
  return <TopicView lang="tr" {...await params} />;
}
