import type { NextConfig } from "next";
import { fileURLToPath } from "node:url";

const nextConfig: NextConfig = {
  ...(process.env.VERICLAIM_STANDALONE === "true" ? {
    output: "standalone" as const,
    outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  } : {}),
  cacheComponents: true,
  experimental: {
    // The auth proxy buffers request bodies; allow a full dossier upload (6 × 10 MB plus multipart
    // overhead). Route handlers still enforce the exact per-file, count and total limits.
    proxyClientMaxBodySize: "61mb",
  },
  partialPrefetching: true,
  turbopack: {
    root: fileURLToPath(new URL("../..", import.meta.url)),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
