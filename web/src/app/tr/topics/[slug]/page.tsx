import { TopicView, getTopicMetadata, getTopicStaticParams } from "@/views/TopicView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getTopicStaticParams("tr");
}

export async function generateMetadata({ params }: PageProps<"/tr/topics/[slug]">) {
  return getTopicMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/topics/[slug]">) {
  return <TopicView lang="tr" {...await params} />;
}
