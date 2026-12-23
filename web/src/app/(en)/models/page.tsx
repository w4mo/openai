import { ModelsIndexView, getModelsIndexMetadata } from "@/views/ModelsIndexView";

export const metadata = getModelsIndexMetadata("en");

export default function Page() {
  return <ModelsIndexView lang="en" />;
}
