// Minimal static file server that behaves like the production nginx setup for
// a Next static export (no Next server involved):
//
//   location / { try_files $uri $uri/index.html =404; }   error_page 404 /404.html;
//   location /tr/ { error_page 404 /tr/404.html; ... }      (falls back to /404.html)
//   location = /404.html, = /tr/404.html { internal; }
//
// - `/a/b/`         -> a/b/index.html (200) or 404
// - `/a/b` (a dir)  -> 301 to `/a/b/` (nginx's directory redirect)
// - `/a/b.txt`      -> the file (200)
// - anything else   -> 404 with the body of 404.html, or of tr/404.html for
//                      paths under /tr/ when that file exists (as nginx)
// - `/404.html`, `/tr/404.html` themselves -> 404 (error documents only)
// Query strings are ignored. Paths are URL-decoded and confined to the root.
//
// Usage: node tests/support/static-server.mjs <rootDir> <port>
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { TEST_HOST, TEST_PORT } from "./ports.mjs";

const root = path.resolve(process.argv[2] ?? "out");
const port = Number(process.argv[3] ?? TEST_PORT);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".xml": "application/xml; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function send(res, status, file, method, extraHeaders = {}) {
  const body = file ? fs.readFileSync(file) : Buffer.from("Not Found");
  const type = file ? (TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream") : "text/plain";
  res.writeHead(status, { "Content-Type": type, "Content-Length": body.length, "Cache-Control": "no-cache", ...extraHeaders });
  res.end(method === "HEAD" ? undefined : body);
}

const server = http.createServer((req, res) => {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  const url = new URL(req.url ?? "/", "http://localhost");
  // Readiness probe for Playwright's webServer (works even if the root is missing).
  if (url.pathname === "/__static-server-health") {
    res.writeHead(200, { "Content-Type": "text/plain" }).end(fs.existsSync(root) ? "ok" : "root missing");
    return;
  }
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    send(res, 400, null, method);
    return;
  }
  const abs = path.join(root, rel);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    send(res, 403, null, method);
    return;
  }
  const trNotFound = path.join(root, "tr", "404.html");
  const notFound = rel.startsWith("/tr/") && isFile(trNotFound) ? trNotFound : path.join(root, "404.html");
  if (rel === "/404.html" || rel === "/tr/404.html") return send(res, 404, isFile(notFound) ? notFound : null, method);

  if (rel.endsWith("/")) {
    const index = path.join(abs, "index.html");
    if (isFile(index)) return send(res, 200, index, method);
    return send(res, 404, isFile(notFound) ? notFound : null, method);
  }
  if (isFile(abs)) return send(res, 200, abs, method);
  if (isDir(abs)) {
    res.writeHead(301, { Location: url.pathname + "/" + url.search }).end();
    return;
  }
  return send(res, 404, isFile(notFound) ? notFound : null, method);
});

server.listen(port, TEST_HOST, () => {
  console.log(`static-server: serving ${root} on http://${TEST_HOST}:${port}`);
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
