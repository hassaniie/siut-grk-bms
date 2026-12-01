import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import "./globals.css";

export const metadata: Metadata = {
  title: "SIUT Gujjar Khan · BMS",
  description: "SIUT Trust Hospital Gujjar Khan — Building Management System HMI",
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  themeColor: "#0b0d10",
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
