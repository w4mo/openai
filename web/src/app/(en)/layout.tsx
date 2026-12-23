import { fontClassName } from "../_shared/fonts";
import { RootDocument, rootMetadata, rootViewport } from "../_shared/RootDocument";

// Root layout of the English tree (served at the site root). Site chrome is
// rendered by each view through `PageShell`, because the language switcher
// needs the page's own alternate URL, which a layout cannot know.
export const metadata = rootMetadata("en");
export const viewport = rootViewport;

export default function EnglishRootLayout({ children }: LayoutProps<"/">) {
  return <RootDocument lang="en" fontClassName={fontClassName}>{children}</RootDocument>;
}
