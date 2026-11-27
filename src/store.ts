import { create } from "zustand";
import { api } from "./api";
import type { Tag, TaskList, VaultStatus, View } from "./types";

export interface ToastItem {
  id: number;
  text: string;
  type: "info" | "success" | "error";
  /** 可选的跳转操作，例如「去配置」 */
  action?: { label: string; onClick: () => void };
}

interface Countdown {
  secs: number;
  startedAt: number;
}

/** 数据域：各页面只订阅自己关心的域，避免一处变更触发全量重拉 */
export type DataDomain =
  | "tasks"
  | "notes"
  | "vault"
  | "expiry"
  | "clipboard"
  | "reminders"
  | "settings"
  | "resources"
  | "agent";

const DOMAINS: DataDomain[] = [
  "tasks",
  "notes",
  "vault",
  "expiry",
  "clipboard",
  "reminders",
  "settings",
  "resources",
  "agent",
];

function emptyVersions(): Record<DataDomain, number> {
  return DOMAINS.reduce(
    (acc, d) => {
      acc[d] = 0;
      return acc;
    },
    {} as Record<DataDomain, number>,
  );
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
  toast: (text: string, type?: ToastItem["type"], action?: ToastItem["action"]) => void;
  dismiss: (id: number) => void;

  versions: Record<DataDomain, number>;
  /** 不传参数表示所有数据域都失效（用于整体导入、数据目录切换等） */
  bump: (domain?: DataDomain | DataDomain[]) => void;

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

  /** 从插件页点「使用」后，携带到助手的待选中插件 */
  pluginSeed: {
    nonce: number;
    kind: "skill" | "mcp";
    rawId: string;
    name: string;
  } | null;
  openPluginInChat: (kind: "skill" | "mcp", rawId: string, name: string) => void;
  clearPluginSeed: () => void;

  searchSeed: string;
  setSearchSeed: (q: string) => void;

  /** 请求打开设置页的「AI 服务」抽屉 */
  aiServiceOpenRequest: boolean;
  openAiServiceSettings: () => void;
  clearAiServiceOpenRequest: () => void;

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
  toast: (text, type = "info", action) => {
    const id = toastSeq++;
    set({ toasts: [...get().toasts, { id, text, type, action }] });
    // 带操作链接的提示多留一会儿，方便点击
    window.setTimeout(() => get().dismiss(id), action ? 8000 : 3200);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  versions: emptyVersions(),
  bump: (domain) => {
    const targets = domain === undefined ? DOMAINS : Array.isArray(domain) ? domain : [domain];
    set((s) => {
      const next = { ...s.versions };
      for (const d of targets) next[d] = (next[d] ?? 0) + 1;
      return { versions: next };
    });
  },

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

  pluginSeed: null,
  openPluginInChat: (kind, rawId, name) =>
    set((s) => ({
      pluginSeed: { nonce: (s.pluginSeed?.nonce ?? 0) + 1, kind, rawId, name },
      view: "chat",
    })),
  clearPluginSeed: () => set({ pluginSeed: null }),

  searchSeed: "",
  setSearchSeed: (searchSeed) => set({ searchSeed }),

  aiServiceOpenRequest: false,
  openAiServiceSettings: () => set({ view: "settings", aiServiceOpenRequest: true }),
  clearAiServiceOpenRequest: () => set({ aiServiceOpenRequest: false }),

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
