import { CompanyView, getCompanyMetadata, getCompanyStaticParams } from "@/views/CompanyView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getCompanyStaticParams();
}

export async function generateMetadata({ params }: PageProps<"/tr/[company]">) {
  return getCompanyMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/[company]">) {
  return <CompanyView lang="tr" {...await params} />;
}
