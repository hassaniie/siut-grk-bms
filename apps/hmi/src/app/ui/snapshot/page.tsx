import type { Metadata } from "next";
import { notFound } from "next/navigation";
import StyleSnapshot from "./StyleSnapshot";

export const metadata: Metadata = { title: "Style snapshot · SIUT Gujjar Khan · BMS" };

/** Visual-regression capture: computed styles of every screen at the supported sizes. Development builds only. */
export default function SnapshotPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <StyleSnapshot />;
}
