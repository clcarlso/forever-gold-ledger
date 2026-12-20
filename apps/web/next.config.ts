import type { NextConfig } from "next";
import path from "node:path";

const config: NextConfig = {
  output: "standalone",
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  transpilePackages: ["@fgl/core", "@fgl/db", "@fgl/engine", "@fgl/market", "@fgl/ledger", "@fgl/commands"],
  serverExternalPackages: ["@electric-sql/pglite", "pg", "@resvg/resvg-js"],
  poweredByHeader: false,
};

export default config;
