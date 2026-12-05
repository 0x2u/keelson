import type { NextConfig } from "next";

const config: NextConfig = {
  // A self-contained server for the Docker image.
  output: "standalone",
  // undici carries the per-server TLS options and ssh2 loads optional native modules at run time: keep both out of the bundle.
  serverExternalPackages: ["undici", "ssh2"],
  // The standalone output is copied into the image of every platform from a single build: it must hold no binary of the platform
  // that built it. sharp (next/image's optimizer, which nothing here uses) is the one native module Next would trace into it.
  outputFileTracingExcludes: { "*": ["node_modules/@img/**", "node_modules/.pnpm/@img+*/**"] },
  poweredByHeader: false,
  // The types and the table of endpoints of the agent API are generated into ../contract and reached through the symlink
  // dashboard/contract: Turbopack only crosses a symlink to a directory it has been told about.
  experimental: { turbopackAdditionalRoots: { contract: { path: "../contract" } } },
  // `next dev` prints the arguments of every server action it runs. Some actions take secrets (a variable's value, a
  // password, a private key): never let them reach a log, even in development.
  logging: { serverFunctions: false },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "Cache-Control", value: "no-store" },
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        ],
      },
    ];
  },
};

export default config;
