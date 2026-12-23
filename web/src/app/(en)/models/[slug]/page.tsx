import { ModelView, getModelMetadata, getModelStaticParams } from "@/views/ModelView";

export const dynamicParams = false;

export function generateStaticParams() {
  return getModelStaticParams();
}

export async function generateMetadata({ params }: PageProps<"/models/[slug]">) {
  return getModelMetadata("en", await params);
}

export default async function Page({ params }: PageProps<"/models/[slug]">) {
  return <ModelView lang="en" {...await params} />;
}
