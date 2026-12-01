"use client";
import dynamic from "next/dynamic";

const HmiApp = dynamic(() => import("@/shell/HmiApp"), { ssr: false, loading: () => <Boot /> });

function Boot() {
  return (
    <div className="grid h-full place-items-center">
      <div className="text-center">
        <div className="micro">SIUT Trust Hospital · Gujjar Khan</div>
        <div className="big mt-2 text-display-lg">Building Management</div>
      </div>
    </div>
  );
}

export default function Page() {
  return <HmiApp />;
}
