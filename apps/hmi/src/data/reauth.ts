// Confirming the user at an idle console (S4). When the gateway refuses control because nobody has touched this
// console for a while, the shell asks who is there; the refused request is repeated once they are confirmed.
import { create } from "zustand";
import { setReauthHandler } from "./gateway";
import { setLiveReauth } from "./live";

export const useReauth = create<{ open: boolean; waiters: ((ok: boolean) => void)[] }>(() => ({ open: false, waiters: [] }));

/** resolves true once the user is confirmed, false if they cancel; several refused requests share one dialog */
export function askReauth(): Promise<boolean> {
  return new Promise((resolve) => useReauth.setState((s) => ({ open: true, waiters: [...s.waiters, resolve] })));
}
export function finishReauth(ok: boolean) {
  const waiting = useReauth.getState().waiters;
  useReauth.setState({ open: false, waiters: [] });
  for (const w of waiting) w(ok);
}

setReauthHandler(askReauth);
setLiveReauth(askReauth);
