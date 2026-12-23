import { fontClassName } from "../_shared/fonts";
import { RootDocument, rootMetadata, rootViewport } from "../_shared/RootDocument";

// Root layout of the Turkish tree (everything under /tr). See (en)/layout.tsx.
export const metadata = rootMetadata("tr");
export const viewport = rootViewport;

export default function TurkishRootLayout({ children }: LayoutProps<"/tr">) {
  return <RootDocument lang="tr" fontClassName={fontClassName}>{children}</RootDocument>;
}
