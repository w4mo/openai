import { CompareView, getCompareMetadata, getCompareStaticParams } from "@/views/CompareView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getCompareStaticParams();
}

export async function generateMetadata({ params }: PageProps<"/compare/[pair]">) {
  return getCompareMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/compare/[pair]">) {
  return <CompareView lang="en" {...await params} />;
}
