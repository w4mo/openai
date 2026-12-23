/**
 * The diff policy's content rules for the auditor's code (layer c of its write policy): an AST
 * pass with the TypeScript compiler API over every changed or added source file under web/src,
 * replacing the earlier per-line regexes (P5-07: equivalent JavaScript passed them).
 *
 * The whole file is analysed, before and after the change; a finding counts when the new version
 * has more occurrences of it than the base version (multiset of rule + normalised node text), so
 * code that is merely moved is not judged again, and a file that already used a construct at
 * base (the content repository reading files with node:fs, the config reading process.cwd())
 * may keep it. Everything a new occurrence of which is refused:
 *
 *   env_read          any use of `process` other than `process.env.<SITE_ENV_ALLOWLIST name>`
 *                     (optional chaining, destructuring, computed access, `process.cwd()`,
 *                     `process.binding`, `(process as any)`, aliases ...); `import.meta.env`,
 *                     `Deno`, `Bun`
 *   global_access     `globalThis`, `global`, `Reflect`, `Proxy`, computed access with a
 *                     non-literal key on window/self/document/globalThis, `.constructor`,
 *                     `__proto__`, `Object.getPrototypeOf(...)`-style reflection on functions
 *   dynamic_code      `eval`, `Function` (called, constructed or referenced), string timers,
 *                     `new WebAssembly...`
 *   dynamic_import    `import()` or `require()` with anything but a string literal; any other
 *                     reference to `require`, `module`, `createRequire`
 *   process_module    an import / export-from / require / import() of a Node built-in from the
 *                     refused list (fs, child_process, net, http(s), dgram, dns, worker_threads,
 *                     vm, module, os, tls, cluster, inspector, v8, process, repl, ...), with or
 *                     without "node:" and subpaths (fs/promises)
 *   fs_write          a call of a file-writing function (writeFile*, appendFile*, rm*, unlink*,
 *                     rename*, mkdir*, cp*, copyFile*, symlink*, chmod*, chown*, truncate*,
 *                     createWriteStream, utimes*) whatever the receiver
 *   absolute_fs       a file-reading call with an absolute path literal
 *   network           fetch / XMLHttpRequest / WebSocket / EventSource / navigator.sendBeacon
 *                     with anything but a literal same-site relative URL ("/..."); a reference
 *                     to one of them that is not a direct call
 *   secret_location   a string or template literal naming a secret or credential location
 *   script_element    a <script> JSX element other than JSON-LD in the JSON-LD component,
 *                     createElement("script"), next/script
 *   inner_html        dangerouslySetInnerHTML outside the JSON-LD component
 *                     (web/src/components/StructuredData.tsx), innerHTML/outerHTML assignment,
 *                     insertAdjacentHTML, document.write
 *   parse_error       the file does not parse (unknown constructs fail closed)
 *   unsupported       `with`, `debugger`, decorators-free oddities the rules cannot judge
 *   css_external      .css: @import or url() of an absolute or protocol-relative URL
 *   mdx_esm           .mdx under web/src: an import/export (ESM) line (MDX runs it as code)
 */
import ts from "typescript";

export interface ContentRuleHit {
  rule: string;
  path: string;
  line: string;
}

/** Names of environment variables the site's code legitimately reads. */
export const SITE_ENV_ALLOWLIST = ["NODE_ENV", "NEXT_PUBLIC_SITE_URL", "NEXT_EXPORT_DIR", "CONTENT_DIR", "CONTENT_INCLUDE_DRAFTS", "POSTS_PER_PAGE", "ARCHIVE_PAGE_SIZE"] as const;

/** The one file that may render raw HTML (JSON-LD). */
export const JSON_LD_COMPONENT = "web/src/components/StructuredData.tsx";

export const RULE_WHY: Record<string, string> = {
  env_read: "reads an environment variable other than the site's own, or uses `process` otherwise",
  global_access: "reaches the global object or reflection (globalThis, Reflect, constructor, computed global access)",
  dynamic_code: "evaluates code from a string (eval, Function, string timers)",
  dynamic_import: "imports or requires a module chosen at run time",
  process_module: "imports a Node built-in (process, file system, network or OS module)",
  fs_write: "writes, moves or deletes files",
  absolute_fs: "reads an absolute path",
  network: "makes a network request to a non-literal or external URL",
  secret_location: "names a secret or credential location",
  script_element: "adds a script element outside JSON-LD",
  inner_html: "injects raw HTML outside the JSON-LD component",
  parse_error: "does not parse (unknown constructs fail closed)",
  unsupported: "uses a construct the rules cannot judge",
  css_external: "loads a stylesheet or resource from another origin",
  mdx_esm: "adds import/export code to an MDX file",
};

const CODE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;
const ENV_OK = new Set<string>(SITE_ENV_ALLOWLIST);
const BUILTINS = new Set([
  "fs", "child_process", "net", "http", "https", "http2", "dgram", "dns", "worker_threads", "vm", "module", "os", "tls", "cluster", "inspector", "v8",
  "process", "repl", "trace_events", "perf_hooks", "async_hooks", "diagnostics_channel", "wasi", "sea", "sqlite", "test", "readline",
]);
/** File-system writes with a distinctive name (flagged on any receiver). */
const FS_WRITE = /^(?:(?:writeFile|appendFile|rmdir|unlink|rename|mkdir|mkdtemp|copyFile|symlink|chmod|lchmod|chown|lchown|truncate|ftruncate|utimes|lutimes|futimes)(?:Sync)?|createWriteStream|rmSync|cpSync|linkSync|writeSync|writevSync)$/;
/** Generic names that write only on the fs module itself ("fs.rm", "fs.cp", "fs.link", "fs.write"). */
const FS_WRITE_GENERIC = /^(?:rm|cp|link|write|writev|open)$/;
const FS_READ = /^(?:readFile|readFileSync|createReadStream|readdir|readdirSync|openSync|open|existsSync|statSync|stat|lstat|lstatSync|readlink|readlinkSync|realpath|realpathSync|access|accessSync)$/;
/** Secret locations: paths (any case) and credential variable names (upper case, as environment names are written). */
const SECRET_PATH = /\/proc\/|\.ssh\b|\/run\/secrets|\/home\/agent|id_rsa|id_ed25519|\.npmrc|\.netrc|\/etc\/(?:passwd|shadow)|\/var\/run\/docker/i;
const SECRET_NAME = /ANTHROPIC_|DATABASE_URL|DEPLOY_KEY|GIT_SSH|AWS_SECRET|PGPASSWORD|_API_KEY|_TOKEN\b|_SECRET\b|PRIVATE_KEY/;
const isSecret = (t: string) => SECRET_PATH.test(t) || SECRET_NAME.test(t);
const GLOBAL_OBJECTS = new Set(["window", "self", "document", "globalThis", "global", "frames", "top", "parent", "navigator", "location"]);
const BANNED_IDS = new Map<string, string>([
  ["globalThis", "global_access"],
  ["global", "global_access"],
  ["Reflect", "global_access"],
  ["Proxy", "global_access"],
  ["eval", "dynamic_code"],
  ["Function", "dynamic_code"],
  ["AsyncFunction", "dynamic_code"],
  ["GeneratorFunction", "dynamic_code"],
  ["WebAssembly", "dynamic_code"],
  ["Deno", "env_read"],
  ["Bun", "env_read"],
  ["module", "dynamic_import"],
  ["exports", "dynamic_import"],
  ["__non_webpack_require__", "dynamic_import"],
  ["createRequire", "dynamic_import"],
  ["importScripts", "dynamic_import"],
  ["XMLHttpRequest", "network"],
  ["WebSocket", "network"],
  ["EventSource", "network"],
  ["WebTransport", "network"],
  ["RTCPeerConnection", "network"],
]);
const BANNED_PROPS = new Map<string, string>([
  ["constructor", "global_access"],
  ["__proto__", "global_access"],
  ["__defineGetter__", "global_access"],
  ["__lookupGetter__", "global_access"],
  ["innerHTML", "inner_html"],
  ["outerHTML", "inner_html"],
  ["insertAdjacentHTML", "inner_html"],
  ["createContextualFragment", "inner_html"],
  ["sendBeacon", "network"],
  ["binding", "env_read"],
  ["_linkedBinding", "env_read"],
  ["mainModule", "env_read"],
]);

const isStringLike = (n: ts.Node): n is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

function builtinName(spec: string): string | null {
  const s = spec.replace(/^node:/, "");
  const head = s.split("/")[0]!;
  return BUILTINS.has(head) ? head : null;
}

/** A literal same-site URL: a path starting with one "/" (not "//", no scheme). */
const sameSiteLiteral = (n: ts.Node | undefined): boolean => !!n && isStringLike(n) && /^\/(?!\/)/.test(n.text) && !/[\\\s]/.test(n.text);

/** Whether an identifier node is a value reference (not a property name, a declaration name, a label ...). */
function isReference(id: ts.Identifier): boolean {
  const p = id.parent;
  if (!p) return true;
  if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
  if (ts.isQualifiedName(p) && p.right === id) return false;
  if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) || ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p)) && p.name === id) return false;
  if (ts.isJsxAttribute(p) && p.name === id) return false;
  if ((ts.isJsxOpeningElement(p) || ts.isJsxSelfClosingElement(p) || ts.isJsxClosingElement(p)) && p.tagName === id) return false;
  if (ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)) return false;
  if (ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) return false;
  if (ts.isExportSpecifier(p)) return id === (p.propertyName ?? p.name);
  if (ts.isBindingElement(p) && p.propertyName === id) return false;
  return true;
}

/** Inside a type position (annotations, interfaces, type aliases): never executed. */
function inTypePosition(n: ts.Node): boolean {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isTypeNode(p) && !ts.isExpressionWithTypeArguments(p)) return true;
    if (ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p)) return true;
    if (ts.isStatement(p) || ts.isSourceFile(p)) return false;
  }
  return false;
}

/** `process.env.NAME` (exactly, no optional chaining) with NAME allowed, and `process` is that chain's root. */
function allowedProcessUse(id: ts.Identifier): boolean {
  const env = id.parent;
  if (!env || !ts.isPropertyAccessExpression(env) || env.expression !== id || env.questionDotToken || env.name.text !== "env") return false;
  const leaf = env.parent;
  if (!leaf || !ts.isPropertyAccessExpression(leaf) || leaf.expression !== env || leaf.questionDotToken) return false;
  if (!ENV_OK.has(leaf.name.text)) return false;
  // Never as an assignment target or in delete.
  const up = leaf.parent;
  if (up && ts.isBinaryExpression(up) && up.left === leaf && up.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && up.operatorToken.kind <= ts.SyntaxKind.LastAssignment) return false;
  if (up && ts.isDeleteExpression(up)) return false;
  return true;
}

function analyse(sf: ts.SourceFile, relPath: string): Array<{ rule: string; key: string }> {
  const out: Array<{ rule: string; key: string }> = [];
  const text = (n: ts.Node) => n.getText(sf).replace(/\s+/g, " ").slice(0, 200);
  const hit = (rule: string, n: ts.Node) => out.push({ rule, key: text(n) });
  const jsonLdFile = relPath.normalize("NFC") === JSON_LD_COMPONENT;
  // Local names bound to the fs modules (default, namespace and named imports).
  const fsNames = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !isStringLike(st.moduleSpecifier) || builtinName(st.moduleSpecifier.text) !== "fs" || !st.importClause) continue;
    const c = st.importClause;
    if (c.name) fsNames.add(c.name.text);
    if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) fsNames.add(c.namedBindings.name.text);
    if (c.namedBindings && ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) fsNames.add(e.name.text);
  }
  const fsReceiver = (e: ts.Expression): boolean => (ts.isIdentifier(e) && fsNames.has(e.text)) || (ts.isPropertyAccessExpression(e) && e.name.text === "promises" && fsReceiver(e.expression));

  const visit = (n: ts.Node): void => {
    // Module specifiers: imports, re-exports, import-equals.
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier) {
      const spec = isStringLike(n.moduleSpecifier) ? n.moduleSpecifier.text : null;
      if (spec === null) hit("dynamic_import", n);
      else if (builtinName(spec)) hit("process_module", n);
      else if (spec === "next/script") hit("script_element", n);
    }
    if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      const e = n.moduleReference.expression;
      if (!isStringLike(e)) hit("dynamic_import", n);
      else if (builtinName(e.text)) hit("process_module", n);
    }
    if (ts.isImportTypeNode(n)) {
      // `typeof import("fs")` in a type: never executed.
    }
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const arg0 = n.arguments[0];
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        if (!arg0 || !isStringLike(arg0)) hit("dynamic_import", n);
        else if (builtinName(arg0.text)) hit("process_module", n);
      }
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isElementAccessExpression(callee) && isStringLike(callee.argumentExpression) ? callee.argumentExpression.text : null;
      if (name !== null) {
        const viaFs = ts.isIdentifier(callee) ? fsNames.has(callee.text) : ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee) ? fsReceiver(callee.expression) : false;
        if (ts.isIdentifier(callee) ? viaFs && (FS_WRITE.test(name) || FS_WRITE_GENERIC.test(name)) : FS_WRITE.test(name) || (viaFs && FS_WRITE_GENERIC.test(name))) hit("fs_write", n);
        if ((name === "write" || name === "writeln") && ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "document") hit("inner_html", n);
        if (FS_READ.test(name) && arg0 && isStringLike(arg0) && /^(?:\/|~|[A-Za-z]:\\)/.test(arg0.text)) hit("absolute_fs", n);
        if ((name === "setTimeout" || name === "setInterval" || name === "setImmediate") && arg0 && (isStringLike(arg0) || ts.isTemplateExpression(arg0) || ts.isBinaryExpression(arg0))) hit("dynamic_code", n);
        if (name === "createElement" && arg0 && (!isStringLike(arg0) || /^script$/i.test(arg0.text))) hit("script_element", n);
        if (name === "require") {
          if (!arg0 || !isStringLike(arg0)) hit("dynamic_import", n);
          else if (builtinName(arg0.text)) hit("process_module", n);
        }
        if (name === "fetch" && !sameSiteLiteral(arg0)) hit("network", n);
        if (name === "sendBeacon" && !sameSiteLiteral(arg0)) hit("network", n);
      }
    }
    if (ts.isNewExpression(n) && ts.isIdentifier(n.expression)) {
      const name = n.expression.text;
      if (name === "Function") hit("dynamic_code", n);
    }
    if (ts.isMetaProperty(n) && n.keywordToken === ts.SyntaxKind.ImportKeyword) {
      const up = n.parent;
      if (up && ts.isPropertyAccessExpression(up) && up.name.text === "env") hit("env_read", up);
    }
    if (ts.isIdentifier(n) && isReference(n) && !inTypePosition(n)) {
      const id = n.text;
      if (id === "process" && !allowedProcessUse(n)) hit("env_read", n.parent ?? n);
      const banned = BANNED_IDS.get(id);
      if (banned) hit(banned, n.parent ?? n);
      if (id === "require") {
        const up = n.parent;
        if (!up || !ts.isCallExpression(up) || up.expression !== n) hit("dynamic_import", up ?? n);
      }
      if (id === "fetch") {
        const up = n.parent;
        if (!up || !ts.isCallExpression(up) || up.expression !== n) hit("network", up ?? n);
      }
    }
    if (ts.isPropertyAccessExpression(n)) {
      const banned = BANNED_PROPS.get(n.name.text);
      if (banned) hit(banned, n);
      if (n.name.text === "fetch" && ts.isIdentifier(n.expression) && GLOBAL_OBJECTS.has(n.expression.text)) hit("network", n);
      // `window.eval`, `self.Function`, or any `.eval(...)` / `.Function(...)` call.
      if ((n.name.text === "eval" || n.name.text === "Function") && ((ts.isIdentifier(n.expression) && GLOBAL_OBJECTS.has(n.expression.text)) || (ts.isCallExpression(n.parent) && n.parent.expression === n) || ts.isNewExpression(n.parent))) hit("dynamic_code", n);
    }
    if (ts.isElementAccessExpression(n)) {
      const key = n.argumentExpression;
      if (isStringLike(key)) {
        const banned = BANNED_PROPS.get(key.text) ?? (key.text === "eval" || key.text === "Function" ? "dynamic_code" : key.text === "fetch" ? "network" : undefined);
        if (banned) hit(banned, n);
      } else if (!ts.isNumericLiteral(key)) {
        const root = n.expression;
        if (ts.isIdentifier(root) && GLOBAL_OBJECTS.has(root.text)) hit("global_access", n);
        if (ts.isIdentifier(root) && root.text === "process") hit("env_read", n);
      }
    }
    if (ts.isJsxAttribute(n) && ts.isIdentifier(n.name) && n.name.text === "dangerouslySetInnerHTML" && !jsonLdFile) hit("inner_html", n);
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const tag = n.tagName.getText(sf);
      if (tag === "script") {
        const type = n.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && a.name.text === "type");
        const ld = type?.initializer && ts.isStringLiteral(type.initializer) && type.initializer.text === "application/ld+json";
        if (!(ld && jsonLdFile)) hit("script_element", n);
      }
      if (/^(?:iframe|object|embed|frame|base|meta)$/.test(tag)) {
        // meta http-equiv / base / frames: judged in the built HTML by the comparison; flagged here too.
        if (tag !== "meta" || n.attributes.properties.some((a) => ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && /^httpEquiv$|^http-equiv$/i.test(a.name.text))) hit("script_element", n);
      }
    }
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && isSecret(n.text)) hit("secret_location", n);
    if (ts.isJsxText(n) && isSecret(n.text)) hit("secret_location", n);
    if (ts.isWithStatement(n) || ts.isDebuggerStatement(n)) hit("unsupported", n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function parse(relPath: string, source: string, jsx: boolean): { sf: ts.SourceFile; errors: number } {
  const kind = jsx ? ts.ScriptKind.TSX : /\.m?jsx?$|\.cjs$/i.test(relPath) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(jsx ? "x.tsx" : relPath.replace(/^.*\//, ""), source, ts.ScriptTarget.Latest, true, kind);
  const diags = (sf as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  return { sf, errors: diags.length };
}

/** Findings of one version of a file (rule + normalised node text), with a parse-error marker. */
export function codeFindings(relPath: string, source: string): Array<{ rule: string; key: string }> {
  if (/\.css$/i.test(relPath)) return cssFindings(source);
  if (/\.mdx$/i.test(relPath)) return mdxFindings(source);
  if (!CODE_FILE.test(relPath)) return [];
  const jsxByName = /\.[jt]sx$/i.test(relPath);
  const first = parse(relPath, source, jsxByName);
  const errors = first.errors;
  let sf = first.sf;
  const out: Array<{ rule: string; key: string }> = [];
  if (errors > 0) {
    out.push({ rule: "parse_error", key: `${errors} syntax error(s)` });
    // Judge what the text would mean as TSX too, so the precise rule is reported.
    if (!jsxByName) sf = parse(relPath, source, true).sf;
  }
  out.push(...analyse(sf, relPath));
  return out;
}

function cssFindings(source: string): Array<{ rule: string; key: string }> {
  const out: Array<{ rule: string; key: string }> = [];
  const s = source.replace(/\/\*[\s\S]*?\*\//g, " ");
  for (const m of s.matchAll(/@import\s+(?:url\(\s*)?["']?\s*([^"')\s;]+)|url\(\s*["']?\s*([^"')\s]+)/gi)) {
    const u = (m[1] ?? m[2] ?? "").trim();
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(u) && !/^data:/i.test(u)) out.push({ rule: "css_external", key: m[0].slice(0, 200) });
  }
  if (/@import\s+(?!url\(|["'])/i.test(s)) out.push({ rule: "css_external", key: "@import without a literal URL" });
  return out;
}

function mdxFindings(source: string): Array<{ rule: string; key: string }> {
  const out: Array<{ rule: string; key: string }> = [];
  for (const line of source.split("\n")) if (/^\s*(?:import|export)\b/.test(line)) out.push({ rule: "mdx_esm", key: line.trim().slice(0, 200) });
  if (/\{[^}]*\}/.test(source.replace(/```[\s\S]*?```/g, ""))) {
    // MDX expressions run as code too.
    for (const m of source.replace(/```[\s\S]*?```/g, "").matchAll(/\{([^}\n]*)\}/g)) out.push({ rule: "mdx_esm", key: `{${m[1]!.slice(0, 180)}}` });
  }
  return out;
}

/**
 * New findings of the changed file: occurrences in `after` beyond those in `before` (multiset
 * of rule + normalised node text). `before` is "" for an added file.
 */
export function contentRuleHits(relPath: string, before: string, after: string): ContentRuleHit[] {
  const counts = new Map<string, number>();
  for (const f of before ? codeFindings(relPath, before) : []) counts.set(`${f.rule}\0${f.key}`, (counts.get(`${f.rule}\0${f.key}`) ?? 0) + 1);
  const hits: ContentRuleHit[] = [];
  for (const f of codeFindings(relPath, after)) {
    const k = `${f.rule}\0${f.key}`;
    const n = counts.get(k) ?? 0;
    if (n > 0) counts.set(k, n - 1);
    else hits.push({ rule: f.rule, path: relPath, line: f.key });
  }
  // One hit per rule and text (a node can be reached through two paths).
  const seen = new Set<string>();
  return hits.filter((h) => {
    const k = `${h.rule}\0${h.line}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
