import { PricingView, getPricingMetadata } from "@/views/PricingView";

export const metadata = getPricingMetadata("en");

export default function Page() {
  return <PricingView lang="en" />;
}
