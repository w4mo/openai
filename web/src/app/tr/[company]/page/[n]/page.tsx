import { CompanyView, getCompanyMetadata, getCompanyPageParams } from "@/views/CompanyView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getCompanyPageParams("tr");
}

export async function generateMetadata({ params }: PageProps<"/tr/[company]/page/[n]">) {
  return getCompanyMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/[company]/page/[n]">) {
  return <CompanyView lang="tr" {...await params} />;
}
