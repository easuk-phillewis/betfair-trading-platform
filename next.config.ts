import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Standalone output keeps the Docker image small (Tech_Stack.md section 10).
  output: "standalone",
  // Stop `next dev` writing AGENTS.md (AI-agent notes and upgrade reminders).
  // Upgrades are decided by Phil only (CLAUDE.md rule 1).
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
