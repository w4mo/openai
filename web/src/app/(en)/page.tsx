import { HomeView, getHomeMetadata } from "@/views/HomeView";

export const metadata = getHomeMetadata("en");

export default function Page() {
  return <HomeView lang="en" />;
}
