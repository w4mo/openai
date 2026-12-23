// Static server for the code gate's Lighthouse step: serves a static export with the
// production nginx's path rules (deploy/nginx/default.conf.template) and gzip (precompressed
// .gz when present, else on the fly), so transfer-size budgets are measured as in production.
// No dependencies. Runs inside the gate sandbox; binds 127.0.0.1 only.
//
//   node serve-static.mjs <exportDir> <port>
/* global process, console, URL */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";

const [rootArg, portArg] = process.argv.slice(2);
const root = path.resolve(rootArg ?? "out");
const port = Number(portArg ?? 4481);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".json", ".txt", ".xml", ".svg", ".ico"]);

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

function send(req, res, status, file) {
  if (!file) {
    res.writeHead(status, { "content-type": "text/plain" });
    return res.end("not found");
  }
  const ext = path.extname(file).toLowerCase();
  const headers = { "content-type": TYPES[ext] ?? "application/octet-stream", vary: "Accept-Encoding" };
  const gzipOk = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  let body = fs.readFileSync(file);
  if (gzipOk && COMPRESSIBLE.has(ext)) {
    let gz = null;
    if (isFile(`${file}.gz`)) gz = fs.readFileSync(`${file}.gz`);
    else if (body.length >= 1024) gz = zlib.gzipSync(body, { level: 5 });
    if (gz) {
      body = gz;
      headers["content-encoding"] = "gzip";
    }
  }
  headers["content-length"] = body.length;
  res.writeHead(status, headers);
  res.end(req.method === "HEAD" ? undefined : body);
}

const server = http.createServer((req, res) => {
  let rel;
  try {
    rel = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  } catch {
    return send(req, res, 400, null);
  }
  if (rel.includes("\0") || rel.split("/").includes("..")) return send(req, res, 400, null);
  const notFound = rel.startsWith("/tr/") && isFile(path.join(root, "tr", "404.html")) ? path.join(root, "tr", "404.html") : path.join(root, "404.html");
  if (rel === "/404.html" || rel === "/tr/404.html" || /^\/(404|_not-found)(\/|$)/.test(rel)) return send(req, res, 404, isFile(notFound) ? notFound : null);
  const abs = path.join(root, rel);
  if (!abs.startsWith(root)) return send(req, res, 400, null);
  if (rel.endsWith("/")) return isFile(path.join(abs, "index.html")) ? send(req, res, 200, path.join(abs, "index.html")) : send(req, res, 404, isFile(notFound) ? notFound : null);
  if (isFile(abs)) return send(req, res, 200, abs);
  if (isDir(abs)) {
    res.writeHead(301, { location: `${rel}/` });
    return res.end();
  }
  return send(req, res, 404, isFile(notFound) ? notFound : null);
});
server.listen(port, "127.0.0.1", () => console.log(`serve-static: ${root} on http://127.0.0.1:${port}`));
