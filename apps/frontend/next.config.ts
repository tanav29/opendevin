import type { NextConfig } from "next";

const e2bNodeOnly = { browser: "./lib/e2b-node-only.ts" };

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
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
