import type { Metadata } from "next";
import { notFound } from "next/navigation";
import UiKit from "./UiKit";

export const metadata: Metadata = { title: "Components · SIUT Gujjar Khan · BMS" };

/** The component gallery: every design-system component in both themes. Development builds only. */
export default function UiPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <UiKit />;
}
