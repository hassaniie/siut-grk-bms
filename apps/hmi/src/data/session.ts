import { create } from "zustand";
import type { Role, UserInfo } from "@bms/shared";
import { api, ApiError, setUnauthorizedHandler } from "./gateway";

/**
 * The signed-in user. The session itself is an HttpOnly cookie set by the gateway (S4): page scripts never see a
 * token, so a script injected into the page cannot steal one. Only the user's name and role are kept here, for display.
 */
interface SessionState {
  user: UserInfo | null;
  /** signed in with a one-click demo role (re-confirming needs no password) */
  demo: boolean;
  ready: boolean;
  restore: () => Promise<void>;
  login: (username: string, password: string) => Promise<void>;
  demoLogin: (role: Role) => Promise<void>;
  /** sign out: ends the session on the gateway, everywhere it is used */
  logout: () => Promise<void>;
  /** the gateway says the session has ended */
  expire: () => void;
}

const KEY = "bms.user";
type Stored = { user: UserInfo; demo: boolean };
const store = (s: Stored | null) => {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
    localStorage.removeItem("bms.session"); // tokens kept by versions before S4 are dropped
  } catch {}
};

export const useSession = create<SessionState>((set) => ({
  user: null,
  demo: false,
  ready: false,
  restore: async () => {
    let saved: Stored | null = null;
    try {
      const raw = localStorage.getItem(KEY);
      saved = raw ? (JSON.parse(raw) as Stored) : null;
      localStorage.removeItem("bms.session");
    } catch {}
    if (!saved) return set({ user: null, ready: true });
    try {
      // the cookie is the session: ask the gateway whether it is still good
      const user = await api<UserInfo>("/api/auth/me");
      store({ user, demo: saved.demo });
      set({ user, demo: saved.demo, ready: true });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        store(null);
        set({ user: null, ready: true });
      } else set({ user: saved.user, demo: saved.demo, ready: true }); // gateway unreachable: show the console offline
    }
  },
  login: async (username, password) => {
    const r = await api<{ user: UserInfo }>("/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
    store({ user: r.user, demo: false });
    set({ user: r.user, demo: false });
  },
  demoLogin: async (role) => {
    const r = await api<{ user: UserInfo }>("/api/auth/demo", { method: "POST", body: JSON.stringify({ role }) });
    store({ user: r.user, demo: true });
    set({ user: r.user, demo: true });
  },
  logout: async () => {
    try {
      await api("/api/auth/logout", { method: "POST" });
    } catch {}
    store(null);
    set({ user: null, demo: false });
  },
  expire: () => {
    store(null);
    set({ user: null, demo: false });
  },
}));

setUnauthorizedHandler(() => {
  if (useSession.getState().user) useSession.getState().expire();
});
