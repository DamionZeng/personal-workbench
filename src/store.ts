import { create } from "zustand";
import { api } from "./api";
import type { Tag, TaskList, VaultStatus, View } from "./types";

export interface ToastItem {
  id: number;
  text: string;
  type: "info" | "success" | "error";
}

interface Countdown {
  secs: number;
  startedAt: number;
}

interface AppStore {
  view: View;
  setView: (v: View) => void;

  vault: VaultStatus;
  refreshVault: () => Promise<void>;

  settings: Record<string, string>;
  loadSettings: () => Promise<void>;
  updateSetting: (key: string, value: string) => Promise<void>;

  lists: TaskList[];
  tags: Tag[];
  refreshMeta: () => Promise<void>;

  toasts: ToastItem[];
  toast: (text: string, type?: ToastItem["type"]) => void;
  dismiss: (id: number) => void;

  dataVersion: number;
  bump: () => void;

  unlocking: boolean;
  setUnlocking: (v: boolean) => void;

  countdown: Countdown | null;
  startCountdown: (secs: number) => void;
  clearCountdown: () => void;

  activeNoteId: string | null;
  setActiveNoteId: (id: string | null) => void;

  focusTaskId: string | null;
  setFocusTaskId: (id: string | null) => void;

  focusTag: string | null;
  setFocusTag: (tag: string | null) => void;

  agentSessionId: string | null;
  setAgentSessionId: (id: string | null) => void;

  searchSeed: string;
  setSearchSeed: (q: string) => void;

  focusVaultId: string | null;
  setFocusVaultId: (id: string | null) => void;

  clipboardPaused: boolean;
  setClipboardPaused: (v: boolean) => void;

  resourceSeed: { tab: "sheets" | "files"; id?: string; q?: string } | null;
  setResourceSeed: (seed: { tab: "sheets" | "files"; id?: string; q?: string } | null) => void;
}

let toastSeq = 1;

export const useApp = create<AppStore>((set, get) => ({
  view: "dashboard",
  setView: (view) => set({ view }),

  vault: { initialized: false, unlocked: false, count: 0, cooldown: 0, failed: 0 },
  refreshVault: async () => {
    try {
      const vault = await api.vaultStatus();
      set({ vault });
    } catch {
      /* ignore */
    }
  },

  settings: {},
  loadSettings: async () => {
    try {
      const res = await api.settings();
      set({ settings: res.settings });
      applyTheme(res.settings.theme || "system");
    } catch {
      /* ignore */
    }
  },
  updateSetting: async (key, value) => {
    await api.setSetting(key, value);
    set({ settings: { ...get().settings, [key]: value } });
    if (key === "theme") applyTheme(value);
  },

  lists: [],
  tags: [],
  refreshMeta: async () => {
    try {
      const [lists, tags] = await Promise.all([api.lists(), api.tags()]);
      set({ lists, tags });
    } catch {
      /* ignore */
    }
  },

  toasts: [],
  toast: (text, type = "info") => {
    const id = toastSeq++;
    set({ toasts: [...get().toasts, { id, text, type }] });
    window.setTimeout(() => get().dismiss(id), 3200);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  dataVersion: 0,
  bump: () => set({ dataVersion: get().dataVersion + 1 }),

  unlocking: false,
  setUnlocking: (unlocking) => set({ unlocking }),

  countdown: null,
  startCountdown: (secs) => set({ countdown: { secs, startedAt: Date.now() } }),
  clearCountdown: () => set({ countdown: null }),

  activeNoteId: null,
  setActiveNoteId: (activeNoteId) => set({ activeNoteId }),

  focusTaskId: null,
  setFocusTaskId: (focusTaskId) => set({ focusTaskId }),

  focusTag: null,
  setFocusTag: (focusTag) => set({ focusTag }),

  agentSessionId: null,
  setAgentSessionId: (agentSessionId) => set({ agentSessionId }),

  searchSeed: "",
  setSearchSeed: (searchSeed) => set({ searchSeed }),

  focusVaultId: null,
  setFocusVaultId: (focusVaultId) => set({ focusVaultId }),

  clipboardPaused: false,
  setClipboardPaused: (clipboardPaused) => set({ clipboardPaused }),

  resourceSeed: null,
  setResourceSeed: (resourceSeed) => set({ resourceSeed }),
}));

export function applyTheme(theme: string) {
  const dark =
    theme === "dark" ||
    (theme === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
}

export async function doLockVault() {
  try {
    const vault = await api.vaultLock();
    useApp.setState({ vault });
    useApp.getState().clearCountdown();
  } catch {
    /* ignore */
  }
}
