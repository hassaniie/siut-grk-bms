import type { NextConfig } from "next";

// Dev server only: Next.js 16 blocks its live-reload socket for any host other than localhost, so a tablet
// opening http://<this-pc>:3000 would reload itself about every 40 s. Allow private LAN addresses and .local names.
const LAN_DEV_ORIGINS = [
  "192.168.*.*",
  "10.*.*.*",
  ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*.*`),
  "*.local",
];

const nextConfig: NextConfig = {
  transpilePackages: ["@bms/shared"],
  reactStrictMode: false,
  poweredByHeader: false,
  devIndicators: false,
  allowedDevOrigins: LAN_DEV_ORIGINS,
};

export default nextConfig;
