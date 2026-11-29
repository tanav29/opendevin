import type { NextConfig } from "next";

const e2bNodeOnly = { browser: "./lib/e2b-node-only.ts" };

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  redirects() {
    return [
      { source: "/login", destination: "/home/login", permanent: true },
      { source: "/settings", destination: "/home/settings", permanent: true },
      { source: "/p/:id", destination: "/home/p/:id", permanent: true },
      { source: "/s/:id", destination: "/home/s/:id", permanent: true },
    ];
  },
  turbopack: {
    resolveAlias: {
      "node:crypto": e2bNodeOnly,
      "node:fs": e2bNodeOnly,
      "node:os": e2bNodeOnly,
      "node:path": e2bNodeOnly,
      "node:stream": e2bNodeOnly,
      "node:url": e2bNodeOnly,
    },
  },
  experimental: {
    optimizePackageImports: ["@tabler/icons-react", "lucide-react", "@hugeicons/react"],
  },
};

export default nextConfig;
