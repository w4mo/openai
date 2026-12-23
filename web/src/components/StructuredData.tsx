import type { JsonLdGraph } from "@/lib/structured-data/schema";
import { serializeJsonLd } from "@/lib/structured-data/serialize";

/**
 * The page's single JSON-LD block. A data block, not a script: the browser
 * does not execute it, so the CSP hash step (deploy/prepare-static.mjs)
 * skips it. The JSON is escaped by `serializeJsonLd` so no content can close
 * the element.
 */
export function StructuredData({ graph }: { graph: JsonLdGraph | null }) {
  if (!graph) return null;
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(graph) }} />;
}
