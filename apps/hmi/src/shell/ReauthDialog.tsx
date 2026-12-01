"use client";
import { KeyRound, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ROLE_LABEL } from "@bms/shared";
import { toast } from "@/data/commands";
import { api } from "@/data/gateway";
import { finishReauth, useReauth } from "@/data/reauth";
import { useSession } from "@/data/session";
import { Button, Dialog, TextField } from "@/ui";

/**
 * "Confirm it is you" at an idle console. Viewing and acknowledging never wait for it; only control does. A demo role
 * confirms with one click (demo sign-in has no password); an account needs its password. Esc cancels; a click outside
 * does nothing.
 */
export function ReauthDialog() {
  const open = useReauth((s) => s.open);
  const user = useSession((s) => s.user);
  const demo = useSession((s) => s.demo);
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setPw("");
    setErr(null);
  }, [open]);
  if (!user) return null;
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api("/api/auth/reauth", { method: "POST", body: JSON.stringify(demo ? {} : { password: pw }) });
      toast("Confirmed: control is available on this console", "ok");
      finishReauth(true);
    } catch (x) {
      setErr((x as Error).message);
      setPw("");
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      critical
      dismiss="escape"
      form
      eyebrow="Idle console"
      title="Confirm it is you"
      icon={Lock}
      initialFocus={demo ? "confirm" : input}
      confirmLabel={demo ? `Continue as ${ROLE_LABEL[user.role]}` : "Confirm"}
      confirmDisabled={!demo && !pw}
      busy={busy}
      onConfirm={() => void submit()}
      onCancel={() => finishReauth(false)}
      extraActions={
        <Button
          onClick={() => {
            finishReauth(false);
            void useSession.getState().logout();
          }}
        >
          Not me: sign out
        </Button>
      }
      extra={
        !demo || err ? (
          <div className="flex flex-col gap-2">
            {!demo && <TextField ref={input} label={`Password for ${user.username}`} type="password" autoComplete="current-password" icon={KeyRound} value={pw} onChange={setPw} error={err ?? undefined} />}
            {demo && err && (
              <div role="alert" className="text-xs text-p1-text">
                {err}
              </div>
            )}
          </div>
        ) : undefined
      }
    >
      Nobody has used this console for a while. Before it controls the plant again, confirm you are {user.name} ({ROLE_LABEL[user.role]}). Watching and acknowledging alarms never wait for this.
    </Dialog>
  );
}
