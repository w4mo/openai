import { CompareView, getCompareMetadata, getCompareStaticParams } from "@/views/CompareView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getCompareStaticParams();
}

export async function generateMetadata({ params }: PageProps<"/tr/compare/[pair]">) {
  return getCompareMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/compare/[pair]">) {
  return <CompareView lang="tr" {...await params} />;
}
