/**
 * The text of a rendered HTML page, as a reader and as a crawler see it (5.R1). Pure, no
 * dependencies: web/src/lib/content/quality/shared/ holds a byte-identical copy for the web
 * build's own check (web/scripts/check-affiliation.mjs), so the gate's scanner, the post-deploy
 * health check and the production image build read a page the same way.
 *
 *   readerText    text a sighted reader can see: no script/style/template/noscript content,
 *                 nothing inside an element hidden by the `hidden`/`inert` attribute,
 *                 aria-hidden="true", a closed <details> (its <summary> aside), an inline style
 *                 that hides it (display:none, visibility:hidden, opacity:0, font-size 0/1px,
 *                 off-screen positioning, clip, zero size with overflow hidden, scale(0),
 *                 transparent text) or a utility class that does (sr-only, hidden, invisible,
 *                 opacity-0, ... with any responsive prefix). A fast static first pass: the
 *                 gate's browser check decides what CSS really shows.
 *   mainText      readerText inside <main> (the whole body when there is none)
 *   claimTexts    everything a reader, a crawler or a share preview can show, for the
 *                 affiliation rule: ALL text nodes (hidden ones included: a crawler reads
 *                 them), <title>, the meta description, Open Graph and Twitter tags, every
 *                 string value of every JSON-LD block, alt/title/aria-label attributes. Each
 *                 entry is judged as its own text; block boundaries become line breaks so
 *                 sentences never run across elements.
 *
 * Bounded and linear: one pass over at most `MAX_HTML` characters with a tokenizer that never
 * backtracks over attacker-shaped input; nothing is evaluated.
 */

/** An entry of the page's sources list: its title with its link (and publisher, from JSON-LD). */
export interface SourceItem {
  title: string;
  href: string;
  publisher?: string;
}

export interface PageText {
  readerText: string;
  mainText: string;
  claimTexts: string[];
  /**
   * The titles of the sources list, kept out of claimTexts: the text of each link inside a list
   * item of the element with id="sources" (SourcesList), and each JSON-LD `citation` with a
   * `name` and a `url`. For the affiliation rule's sourceTitleClaims (a covered company's own
   * page title is the company's voice); everything else in the list stays in claimTexts.
   */
  sourceItems: SourceItem[];
  /** Whether the document has a <main> element. */
  hasMain: boolean;
}

const MAX_HTML = 5 * 1024 * 1024;
/** A source title is at most this long (web/src/lib/content/schemas.ts sourceSchema). */
const MAX_SOURCE_TITLE = 300;

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "dd", "details", "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
  "header", "hr", "li", "main", "nav", "ol", "option", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "title", "tr", "ul",
]);
/** Elements whose content is never shown as text. */
const RAW_HIDDEN = new Set(["script", "style", "textarea", "xmp", "iframe", "noembed", "noframes"]);
/** Elements whose content a reader never sees (but a crawler may read). */
const HIDDEN_TAGS = new Set(["noscript", "template", "head", "datalist", "object", "svg", "math", "canvas", "audio", "video", "map"]);

/** Utility classes that hide an element (Tailwind and common CSS conventions). */
const HIDE_CLASS = /^(?:sr-only|visually-hidden|screen-reader-text|hidden|invisible|collapse|opacity-0|scale-0|scale-x-0|scale-y-0|text-transparent|h-0|w-0|max-h-0|max-w-0|size-0|text-\[0(?:px|rem|em)?\]|-?indent-\[-?\d{3,}px\]|-?left-\[-?\d{3,}px\]|-?top-\[-?\d{3,}px\]|clip-\S+)$/;

const decodeEntities = (s: string): string =>
  s
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_m, d: string) => safeChar(parseInt(d, 10)))
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

function safeChar(cp: number): string {
  try {
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  } catch {
    return "";
  }
}

/** One attribute of a start tag's attribute text, decoded; null when absent. */
export function tagAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|[\\s/])${name}(?:\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+)))?(?=[\\s/>]|$)`, "i");
  const m = re.exec(attrs);
  if (!m) return null;
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? "");
}

/** Whether an inline style hides the element (or makes its text unreadable). */
export function styleHides(style: string): boolean {
  const s = style.toLowerCase().replace(/\s+/g, "").replace(/!important/g, "");
  const px = (prop: string): number | null => {
    const m = new RegExp(`(?:^|;)${prop}:(-?[\\d.]+)(px|rem|em|vw|vh|%)?`).exec(s);
    if (!m) return null;
    const v = parseFloat(m[1]!);
    return m[2] === "rem" || m[2] === "em" ? v * 16 : m[2] === "vw" || m[2] === "vh" || m[2] === "%" ? v * 10 : v;
  };
  if (/(?:^|;)display:none/.test(s)) return true;
  if (/(?:^|;)visibility:(?:hidden|collapse)/.test(s)) return true;
  if (/(?:^|;)content-visibility:hidden/.test(s)) return true;
  const op = /(?:^|;)opacity:([\d.]+)(%?)/.exec(s);
  if (op && parseFloat(op[1]!) / (op[2] ? 100 : 1) < 0.1) return true;
  const fs = px("font-size");
  if (fs !== null && fs < 6) return true;
  if (/(?:^|;)font-size:0(?![\d.])/.test(s)) return true;
  for (const p of ["left", "top", "right", "bottom", "margin-left", "margin-top", "text-indent", "translate", "inset"]) {
    const v = px(p);
    if (v !== null && Math.abs(v) >= 2000) return true;
  }
  if (/transform:[^;]*(?:translate[xy]?\(\s*-?\d{4,}|scale[xy]?\(0(?:[,)]|\.0))/.test(s)) return true;
  if (/(?:^|;)clip:rect\(0/.test(s) || /clip-path:(?:inset\(50%|circle\(0)/.test(s)) return true;
  const zero = (p: string) => new RegExp(`(?:^|;)(?:max-)?${p}:0(?![\\d.])`).test(s);
  if ((zero("width") || zero("height")) && /overflow:(?:hidden|clip)/.test(s)) return true;
  if (/(?:^|;)(?:-webkit-text-fill-)?color:(?:transparent|rgba\([^)]*,0\)|#[0-9a-f]{6}00\b|#[0-9a-f]{3}0\b)/.test(s)) return true;
  return false;
}

/** Prefixed utilities that show again what an unprefixed hide class hides ("hidden lg:block"). */
const RESHOW: Array<[RegExp, RegExp]> = [
  [/^hidden$/, /^(?:block|flex|grid|inline|inline-block|inline-flex|inline-grid|table|table-row|table-cell|contents|flow-root|list-item)$/],
  [/^invisible$/, /^visible$/],
  [/^(?:sr-only|visually-hidden)$/, /^not-sr-only$/],
  [/^opacity-0$/, /^opacity-(?:[1-9]\d*)$/],
  [/^(?:h-0|max-h-0)$/, /^(?:max-)?h-(?!0$)\S+$/],
];

/**
 * Whether utility classes hide the element at EVERY viewport: an unprefixed hide class that no
 * responsive/state variant shows again. Responsive-only hiding ("lg:hidden", "hidden lg:block")
 * is left to the browser check, which renders each page at a phone and a desktop width.
 */
function classHides(cls: string): boolean {
  const tokens = cls.split(/\s+/).filter(Boolean);
  const plain = tokens.filter((t) => !t.includes(":"));
  const variants = tokens.filter((t) => t.includes(":")).map((t) => t.slice(t.lastIndexOf(":") + 1));
  return plain.some((t) => HIDE_CLASS.test(t) && !RESHOW.some(([hide, show]) => hide.test(t) && variants.some((v) => show.test(v))));
}

function elementHides(name: string, attrs: string): boolean {
  if (HIDDEN_TAGS.has(name)) return true;
  if (tagAttr(attrs, "hidden") !== null || tagAttr(attrs, "inert") !== null) return true;
  if ((tagAttr(attrs, "aria-hidden") ?? "").trim().toLowerCase() === "true") return true;
  if (name === "input" && (tagAttr(attrs, "type") ?? "").toLowerCase() === "hidden") return true;
  const style = tagAttr(attrs, "style");
  if (style && styleHides(style)) return true;
  const cls = tagAttr(attrs, "class");
  if (cls && classHides(cls)) return true;
  return false;
}

interface Frame {
  name: string;
  hidden: boolean;
  main: boolean;
  closedDetails: boolean;
  /** Inside the element with id="sources". */
  sources: boolean;
  /** Inside a list item of it. */
  sourceLi: boolean;
  /** The source title this element's text belongs to (a link in a list item of the sources list). */
  source: { parts: string[]; href: string } | null;
  /** This element opened `source`. */
  opensSource: boolean;
}

/** Text a reader and a crawler see in an HTML document (see the header). */
export function pageText(rawHtml: string): PageText {
  const html = rawHtml.length > MAX_HTML ? rawHtml.slice(0, MAX_HTML) : rawHtml;
  const reader: string[] = [];
  const main: string[] = [];
  const all: string[] = [];
  const attrTexts: string[] = [];
  const jsonLd: string[] = [];
  const sourceItems: SourceItem[] = [];
  let title = "";
  let hasMain = false;
  const stack: Frame[] = [{ name: "#root", hidden: false, main: false, closedDetails: false, sources: false, sourceLi: false, source: null, opensSource: false }];
  const top = () => stack[stack.length - 1]!;
  const closeSource = (f: Frame) => {
    if (!f.opensSource || !f.source) return;
    const t = f.source.parts.join("").replace(/\s+/g, " ").trim();
    // Longer than a source title can be (an unclosed link swallowing the page): ordinary text.
    if (t.length > MAX_SOURCE_TITLE) all.push("\n", t, "\n");
    else if (t) sourceItems.push({ title: t, href: f.source.href });
    f.opensSource = false;
  };
  const tokenRe = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>|<\?[^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html))) {
    const tok = m[0];
    if (m[1]) {
      // End tag: pop to the matching open element (ignore a stray end tag).
      const name = m[1].toLowerCase();
      let i = stack.length - 1;
      while (i > 0 && stack[i]!.name !== name) i--;
      if (i > 0) {
        for (let k = stack.length - 1; k >= i; k--) closeSource(stack[k]!);
        stack.length = i;
      }
      pushBreak(reader, main, all, top(), BLOCK.has(name) ? "\n" : " ");
      continue;
    }
    if (m[2]) {
      const name = m[2].toLowerCase();
      const attrs = m[3] ?? "";
      const parent = top();
      pushBreak(reader, main, all, parent, BLOCK.has(name) ? "\n" : " ");
      for (const a of ["alt", "title", "aria-label", "placeholder"]) {
        const v = tagAttr(attrs, a);
        if (v && v.trim()) attrTexts.push(v);
      }
      if (name === "meta") {
        const key = (tagAttr(attrs, "name") ?? tagAttr(attrs, "property") ?? "").toLowerCase();
        const content = tagAttr(attrs, "content");
        if (content && /^(?:description|og:|twitter:|article:|dc\.|keywords|application-name|apple-mobile-web-app-title|abstract|subject)/.test(key) && !/(?:url|image|site_name:url|type|locale|card|width|height)$/.test(key)) attrTexts.push(content);
      }
      if (RAW_HIDDEN.has(name)) {
        // Raw text up to the matching end tag (no markup inside).
        const close = new RegExp(`</${name}\\s*>`, "ig");
        close.lastIndex = tokenRe.lastIndex;
        const c = close.exec(html);
        const body = html.slice(tokenRe.lastIndex, c ? c.index : html.length);
        tokenRe.lastIndex = c ? c.index + c[0].length : html.length;
        if (name === "script" && /application\/ld\+json/i.test(tagAttr(attrs, "type") ?? "")) jsonLd.push(body);
        if (name === "textarea") all.push(decodeEntities(body));
        continue;
      }
      if (name === "title" && !/\/\s*$/.test(attrs)) {
        const close = /<\/title\s*>/gi;
        close.lastIndex = tokenRe.lastIndex;
        const c = close.exec(html);
        const body = html.slice(tokenRe.lastIndex, c ? c.index : html.length);
        tokenRe.lastIndex = c ? c.index + c[0].length : html.length;
        if (!title) title = decodeEntities(body.replace(/<[^>]*>/g, " "));
        continue;
      }
      if (VOID.has(name) || /\/\s*$/.test(attrs)) continue;
      // <summary> of a closed <details> stays visible; everything else inside it is hidden.
      const inClosed = parent.closedDetails && name !== "summary";
      const isMain = name === "main";
      if (isMain) hasMain = true;
      const sources = parent.sources || tagAttr(attrs, "id") === "sources";
      const href = name === "a" && parent.sourceLi && !parent.source ? tagAttr(attrs, "href") : null;
      stack.push({
        name,
        hidden: parent.hidden || inClosed || elementHides(name, attrs),
        main: parent.main || isMain,
        closedDetails: name === "details" && tagAttr(attrs, "open") === null,
        sources,
        sourceLi: parent.sourceLi || (sources && name === "li"),
        source: href ? { parts: [], href } : parent.source,
        opensSource: Boolean(href),
      });
      if (stack.length > 2000) {
        // Bounded depth on hostile input; a source title cut off here is ordinary text from now on.
        const [gone] = stack.splice(1, 1);
        if (gone?.opensSource) {
          closeSource(gone);
          for (const f of stack) if (f.source === gone.source) f.source = null;
        }
      }
      continue;
    }
    if (tok.startsWith("<")) {
      if (tok.length > 1 && !/^<[!?]/.test(tok)) continue;
      if (tok === "<") all.push("<");
      continue; // comments, doctype, processing instructions
    }
    const text = decodeEntities(tok);
    const f = top();
    if (f.source) f.source.parts.push(text);
    else all.push(text);
    if (!f.hidden) {
      reader.push(text);
      if (f.main) main.push(text);
    }
  }
  const clean = (parts: string[]) =>
    parts
      .join("")
      .split("\n")
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
  const readerText = clean(reader);
  for (let k = stack.length - 1; k > 0; k--) closeSource(stack[k]!);
  const claimTexts = [clean(all), title, ...attrTexts, ...jsonLd.flatMap((j) => jsonStrings(j, sourceItems))].map((t) => t.trim()).filter(Boolean);
  return { readerText, mainText: hasMain ? clean(main) : readerText, claimTexts: [...new Set(claimTexts)], sourceItems, hasMain };
}

function pushBreak(reader: string[], main: string[], all: string[], f: Frame, sep: string): void {
  all.push(sep);
  if (!f.hidden) {
    reader.push(sep);
    if (f.main) main.push(sep);
  }
}

/**
 * Every string value of a JSON document (keys excluded); the raw text when it does not parse.
 * With `sources`: the `name` of each `citation` entry that has a string `url` goes there instead
 * (with its publisher's name), as a source title.
 */
export function jsonStrings(src: string, sources?: SourceItem[]): string[] {
  let data: unknown;
  try {
    data = JSON.parse(src);
  } catch {
    return [src.replace(/\\[nrt]/g, " ")];
  }
  const out: string[] = [];
  const citation = (v: unknown, depth: number) => {
    for (const c of Array.isArray(v) ? v : [v]) {
      const o = c && typeof c === "object" && !Array.isArray(c) ? (c as Record<string, unknown>) : null;
      if (!sources || !o || typeof o.name !== "string" || typeof o.url !== "string" || o.name.length > MAX_SOURCE_TITLE) {
        walk(c, depth + 1);
        continue;
      }
      const p = o.publisher;
      const publisher = typeof p === "string" ? p : p && typeof p === "object" && typeof (p as Record<string, unknown>).name === "string" ? ((p as Record<string, unknown>).name as string) : undefined;
      sources.push({ title: o.name, href: o.url, ...(publisher !== undefined ? { publisher } : {}) });
      for (const [k, x] of Object.entries(o)) if (k !== "name") walk(x, depth + 1);
    }
  };
  const walk = (v: unknown, depth: number) => {
    if (depth > 50 || out.length > 5000) return;
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) for (const x of v) walk(x, depth + 1);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (k === "citation" ? citation : walk)(x, depth + 1);
  };
  walk(data, 0);
  return out;
}

/** Texts of an RSS/Atom document (titles, descriptions, content; CDATA unwrapped, tags removed). */
export function feedTexts(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.slice(0, MAX_HTML).matchAll(/<(title|description|summary|content(?::encoded)?|subtitle|category|dc:creator|author|name)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const inner = m[2]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
    const text = decodeEntities(inner);
    // The content may be escaped HTML: read it as a page.
    // (Source titles included: a feed is judged as plain text, with no sources-list exemption.)
    const page = /<[a-z][\s\S]*>/i.test(text) ? pageText(text) : null;
    out.push(page ? [...page.claimTexts, ...page.sourceItems.map((s) => s.title)].join("\n") : text);
  }
  return out.map((t) => t.trim()).filter(Boolean);
}
