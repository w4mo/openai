import { PricingView, getPricingMetadata } from "@/views/PricingView";

export const metadata = getPricingMetadata("tr");

export default function Page() {
  return <PricingView lang="tr" />;
}
