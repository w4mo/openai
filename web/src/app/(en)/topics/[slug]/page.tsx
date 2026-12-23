import { TopicView, getTopicMetadata, getTopicStaticParams } from "@/views/TopicView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getTopicStaticParams("en");
}

export async function generateMetadata({ params }: PageProps<"/topics/[slug]">) {
  return getTopicMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/topics/[slug]">) {
  return <TopicView lang="en" {...await params} />;
}
