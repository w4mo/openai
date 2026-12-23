import { HomeView, getHomeMetadata, getHomePageParams } from "@/views/HomeView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getHomePageParams("tr");
}

export async function generateMetadata({ params }: PageProps<"/tr/page/[n]">) {
  return getHomeMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/page/[n]">) {
  return <HomeView lang="tr" {...await params} />;
}
