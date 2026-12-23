import { CompareIndexView, getCompareIndexMetadata } from "@/views/CompareIndexView";

export const metadata = getCompareIndexMetadata("en");

export default function Page() {
  return <CompareIndexView lang="en" />;
}
