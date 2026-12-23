import { CompanyView, getCompanyMetadata, getCompanyStaticParams } from "@/views/CompanyView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getCompanyStaticParams();
}

export async function generateMetadata({ params }: PageProps<"/[company]">) {
  return getCompanyMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/[company]">) {
  return <CompanyView lang="en" {...await params} />;
}
