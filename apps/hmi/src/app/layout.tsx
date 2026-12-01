import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import tokens from "@/styles/tokens.json";
import "./globals.css";

/** a colour token's dark value, resolved through its primitive (bg → {slate-950} → its hex) */
function darkColour(name: string): string {
  const all = tokens.color.tokens as { name: string; value: string | Record<string, string> }[];
  const v = all.find((t) => t.name === name)?.value;
  const raw = typeof v === "string" ? v : v?.dark;
  if (!raw) throw new Error(`tokens.json: no colour "${name}"`);
  const ref = /^\{(.+)\}$/.exec(raw);
  return ref ? darkColour(ref[1]) : raw;
}

export const metadata: Metadata = {
  title: "SIUT Gujjar Khan · BMS",
  description: "SIUT Trust Hospital Gujjar Khan — Building Management System HMI",
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: darkColour("bg"), // the browser chrome around the control room's default (dark) screen
};

// Applies the saved theme before first paint (no flash). Dark is the control-room default. Density follows the pointer:
// comfortable (44 px controls, taller rows) on touch, compact on a mouse; bms.density, when set, overrides it.
const themeScript = `(function(){var h=document.documentElement,c=false;try{c=matchMedia('(pointer: coarse)').matches;}catch(e){}try{var t=localStorage.getItem('bms.theme'),d=localStorage.getItem('bms.density');h.dataset.theme=(t==='light'||t==='dark')?t:'dark';h.dataset.density=(d==='compact'||d==='comfortable')?d:(c?'comfortable':'compact');}catch(e){h.dataset.theme='dark';h.dataset.density=c?'comfortable':'compact';}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
