/**
 * What a post body becomes on the site, for the injection screen: the same parse the site
 * runs (web/src/lib/content/mdx.ts compiles with @mdx-js/mdx + remark-gfm, i.e. micromark
 * with the MDX and GFM extensions), walked as a syntax tree. Character references are
 * decoded ("https&#58;//" is "https://"), GFM autolink literals ("www.example.com") are
 * links, reference-style links resolve to their definitions, and JSX attribute values are
 * read as written.
 *
 * A body the MDX parser refuses (the site's gate refuses it too) is parsed as plain Markdown
 * with GFM, which never throws, so the screen still sees its links and text.
 */
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mdxFromMarkdown } from "mdast-util-mdx";
import { gfm } from "micromark-extension-gfm";
import { mdxjs } from "micromark-extension-mdxjs";

export interface MdxView {
  /** Visible and model-readable text (decoded): text, code, image alt, JSX attribute strings. */
  text: string[];
  /** Every link target the page would carry (links, images, definitions, JSX href/src, figure sources ...). */
  links: string[];
  /** Names of the JSX elements the body writes (`PriceBars`, `abbr`, ...). */
  jsx: string[];
}

interface Node {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  children?: Node[];
  name?: string | null;
  attributes?: Array<{ type: string; name?: string; value?: unknown }>;
}

function parse(body: string): Node {
  try {
    return fromMarkdown(body, { extensions: [mdxjs(), gfm()], mdastExtensions: [mdxFromMarkdown(), gfmFromMarkdown()] }) as unknown as Node;
  } catch {
    return fromMarkdown(body, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as Node;
  }
}

const URL_ATTR = /^(?:href|src|cite|action|formaction|poster|srcset|url)$/i;
/** Figure `source`: one URL or several separated by spaces (web/src/lib/content/figures/spec.ts). */
const URL_LIST_ATTR = /^source$/;

export function mdxView(body: string): MdxView {
  const view: MdxView = { text: [], links: [], jsx: [] };
  const walk = (n: Node) => {
    if (typeof n.url === "string") view.links.push(n.url);
    if (typeof n.alt === "string" && n.alt) view.text.push(n.alt);
    if (typeof n.value === "string" && n.type !== "yaml") view.text.push(n.value);
    if ((n.type === "mdxJsxFlowElement" || n.type === "mdxJsxTextElement") && n.name) view.jsx.push(n.name);
    for (const a of n.attributes ?? []) {
      const v = typeof a.value === "string" ? a.value : a.value && typeof a.value === "object" && typeof (a.value as { value?: unknown }).value === "string" ? String((a.value as { value: string }).value) : null;
      if (v === null) continue;
      if (a.name && URL_ATTR.test(a.name)) view.links.push(v);
      else if (a.name && URL_LIST_ATTR.test(a.name)) view.links.push(...v.split(/\s+/).filter(Boolean));
      else view.text.push(v);
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(parse(body));
  return view;
}
