"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { connect, disconnect, useLive } from "@/data/live";
import { useSession } from "@/data/session";
import { useView } from "@/state/view";
import { AlarmAnnouncer } from "./AlarmAnnouncer";
import { OperatorKeys } from "./OperatorKeys";
import { ReauthDialog } from "./ReauthDialog";
import Shell from "./Shell";

export default function HmiApp() {
  const router = useRouter();
  const { ready, user, restore } = useSession();
  const registry = useLive((s) => s.registry);
  const conn = useLive((s) => s.conn);

  useEffect(() => {
    void restore();
    document.documentElement.dataset.theme = useView.getState().theme;
  }, [restore]);
  useEffect(() => {
    if (!ready) return;
    if (!user) {
      router.replace("/login");
      return;
    }
    void connect();
    return () => disconnect();
  }, [ready, user, router]);

  if (!ready || !user) return null;
  if (!registry)
    return (
      <div className="grid h-full place-items-center">
        <div className="text-center">
          <div className="micro">SIUT Trust Hospital · Gujjar Khan</div>
          <div className="big mt-3 text-display-lg">Connecting to BMS gateway…</div>
          <div className="mt-3 text-xs text-ink-3">{conn === "offline" ? "Gateway unreachable — retrying. Start it with `npm run dev:gateway`." : "Loading device registry"}</div>
        </div>
      </div>
    );
  return (
    <>
      <Shell />
      <OperatorKeys />
      <AlarmAnnouncer />
      <ReauthDialog />
    </>
  );
}
