import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Sem isto, o `next dev` reescreve o AGENTS.md do repositório.
  agentRules: false,
  experimental: { agentUpgrade: false },
  turbopack: { root: import.meta.dirname },
};

export default nextConfig;
