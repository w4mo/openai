import { CompanyView, getCompanyMetadata, getCompanyPageParams } from "@/views/CompanyView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getCompanyPageParams("en");
}

export async function generateMetadata({ params }: PageProps<"/[company]/page/[n]">) {
  return getCompanyMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/[company]/page/[n]">) {
  return <CompanyView lang="en" {...await params} />;
}
