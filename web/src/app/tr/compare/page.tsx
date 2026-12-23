import { CompareIndexView, getCompareIndexMetadata } from "@/views/CompareIndexView";

export const metadata = getCompareIndexMetadata("tr");

export default function Page() {
  return <CompareIndexView lang="tr" />;
}
