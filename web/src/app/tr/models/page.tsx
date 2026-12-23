import { ModelsIndexView, getModelsIndexMetadata } from "@/views/ModelsIndexView";

export const metadata = getModelsIndexMetadata("tr");

export default function Page() {
  return <ModelsIndexView lang="tr" />;
}
