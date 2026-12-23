import { HomeView, getHomeMetadata, getHomePageParams } from "@/views/HomeView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getHomePageParams("en");
}

export async function generateMetadata({ params }: PageProps<"/page/[n]">) {
  return getHomeMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/page/[n]">) {
  return <HomeView lang="en" {...await params} />;
}
