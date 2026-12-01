"use client";
import dynamic from "next/dynamic";

// Client-only: the screen depends on the saved theme, the clock, motion preferences and WebGL.
const LoginApp = dynamic(() => import("./LoginApp"), { ssr: false, loading: () => <div className="h-full bg-bg" /> });

export default function LoginPage() {
  return <LoginApp />;
}
