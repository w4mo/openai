import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Fully static site: `next build` writes HTML/CSS/JS to `out/`, served by nginx.
  // (cacheComponents / partialPrefetching are unsupported with export, so they are off.)
  output: "export",
  // Test-only override: with `output: "export"` a custom distDir is the export
  // destination (build artifacts stay in .next). The edge-case suite sets
  // NEXT_EXPORT_DIR to export fixture builds next to, never over, `out/`.
  ...(process.env.NEXT_EXPORT_DIR ? { distDir: process.env.NEXT_EXPORT_DIR } : {}),
  // Emit `/blog/x/index.html` and link to `/blog/x/`. A plain static server
  // (nginx `index index.html`) serves these without per-route rewrite rules.
  trailingSlash: true,
  // The default next/image loader needs a server; serve images as-is.
  images: { unoptimized: true },
  experimental: {
    // The site has several root layouts (English tree, Turkish tree under /tr),
    // so there is no single layout to compose the 404 from;
    // `app/global-not-found.tsx` renders the exported `404.html` instead.
    globalNotFound: true,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
