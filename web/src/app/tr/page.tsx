import { HomeView, getHomeMetadata } from "@/views/HomeView";

export const metadata = getHomeMetadata("tr");

export default function Page() {
  return <HomeView lang="tr" />;
}
