import { ModelView, getModelMetadata, getModelStaticParams } from "@/views/ModelView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getModelStaticParams();
}

export async function generateMetadata({ params }: PageProps<"/tr/models/[slug]">) {
  return getModelMetadata("tr", await params);
}

export default async function Page({ params }: PageProps<"/tr/models/[slug]">) {
  return <ModelView lang="tr" {...await params} />;
}
