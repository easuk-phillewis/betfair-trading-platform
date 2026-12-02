import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Standalone output keeps the Docker image small (Tech_Stack.md section 10).
  output: "standalone",
};

export default nextConfig;
