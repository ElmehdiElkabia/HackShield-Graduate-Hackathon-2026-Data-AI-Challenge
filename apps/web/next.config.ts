import type { NextConfig } from "next";
// The repository root .env is the only configuration file (see root-env.mjs).
import "./root-env.mjs";
import { fileURLToPath } from "node:url";

const nextConfig: NextConfig = {
  ...(process.env.VERICLAIM_STANDALONE === "true" ? {
    output: "standalone" as const,
    outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
  } : {}),
  poweredByHeader: false,
  // Workspace pages may not be framed by other sites (clickjacking) or sniffed into another type.
  // 'self' keeps the sandboxed same-origin PDF preview in the claim wizard working. API routes set
  // their own headers (file downloads use a stricter sandboxing policy).
  async headers() {
    return [{
      source: "/((?!api/).*)",
      headers: [
        { key: "Content-Security-Policy", value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self'" },
        { key: "X-Frame-Options", value: "SAMEORIGIN" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    }];
  },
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
