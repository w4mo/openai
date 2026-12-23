import { createProcessor } from "@mdx-js/mdx";
import remarkGfm from "remark-gfm";

/**
 * The one MDX parse (MDX syntax + GFM, no transforms) shared by the safety check (mdx-safety.ts
 * `analyzeMdx`) and the quality gate's body analysis (quality/analyze.ts): both read the same
 * tree of the same body, so a body is parsed once per process instead of once per reader.
 *
 * The returned tree is shared: callers must treat it as read-only. A syntax error is cached too
 * and thrown again (the same error object) on every call for that body.
 */
let parser: ReturnType<typeof createProcessor> | undefined;
const getParser = () => (parser ??= createProcessor({ format: "mdx", remarkPlugins: [remarkGfm] }));

type Entry = { tree: unknown } | { error: unknown };
const cache = new Map<string, Entry>();
/** Bodies kept (posts + hubs of a large library, with room to spare); the oldest entry goes first. */
const MAX_ENTRIES = 2000;

export function parseMdxTree(body: string): unknown {
  let entry = cache.get(body);
  if (!entry) {
    try {
      entry = { tree: getParser().parse(body) };
    } catch (error) {
      entry = { error };
    }
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(body, entry);
  }
  if ("error" in entry) throw entry.error;
  return entry.tree;
}
