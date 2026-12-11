import type { NextConfig } from "next";

// Dev server only: Next.js 16 blocks its live-reload socket for any host other than localhost, so a tablet
// opening http://<this-pc>:3000 would reload itself about every 40 s. Allow private LAN addresses and .local names.
const LAN_DEV_ORIGINS = [
  "192.168.*.*",
  "10.*.*.*",
  ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*.*`),
  "*.local",
];

// Hosted demo (HMI on Vercel, gateway on Render): set BMS_GATEWAY_ORIGIN (e.g. https://bms-gateway.onrender.com) when
// building. This host then forwards /api/* to the gateway, so the session cookie is first-party on the HMI's own domain
// (browsers block cross-site cookies), and the live socket connects straight to the gateway with a one-minute ticket.
const GATEWAY_ORIGIN = (process.env.BMS_GATEWAY_ORIGIN ?? "").trim().replace(/\/$/, "");

const nextConfig: NextConfig = {
  transpilePackages: ["@bms/shared"],
  reactStrictMode: false,
  poweredByHeader: false,
  devIndicators: false,
  allowedDevOrigins: LAN_DEV_ORIGINS,
  ...(GATEWAY_ORIGIN
    ? {
        env: { NEXT_PUBLIC_GATEWAY_WS: GATEWAY_ORIGIN.replace(/^http/, "ws") },
        rewrites: async () => [{ source: "/api/:path*", destination: `${GATEWAY_ORIGIN}/api/:path*` }],
      }
    : {}),
};

export default nextConfig;
