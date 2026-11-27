import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { useApp, doLockVault } from "./store";
import { api } from "./api";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { Modal, Toasts, TooltipLayer } from "./components/Common";
import { Dashboard } from "./pages/Dashboard";
import { Tasks } from "./pages/Tasks";
import { Notes } from "./pages/Notes";
import { Vault } from "./pages/Vault";
import { Expiry } from "./pages/Expiry";
import { ClipboardPage } from "./pages/ClipboardPage";
import { Reminders } from "./pages/Reminders";
import { SettingsPage } from "./pages/Settings";
import { Resources } from "./pages/Resources";
import { Assistant } from "./pages/Assistant";
import { Plugins } from "./pages/Plugins";
import { runningSessions } from "./agent/running";
import type { View } from "./types";

/** 后端事件里会携带的字段（不同事件取用不同子集） */
type BackendEventPayload = {
  sessionId?: string;
  running?: boolean;
  q?: string;
};

function CurrentPage({ unread }: { unread: number }) {
  const view = useApp((s) => s.view);
  switch (view) {
    case "tasks":
      return <Tasks />;
    case "notes":
      return <Notes />;
    case "vault":
      return <Vault />;
    case "expiry":
      return <Expiry />;
    case "resources":
      return <Resources />;
    case "clipboard":
      return <ClipboardPage />;
    case "reminders":
      return <Reminders />;
    case "settings":
      return <SettingsPage />;
    case "chat":
      return <Assistant />;
    case "plugins":
      return <Plugins />;
    default:
      return <Dashboard unread={unread} />;
  }
}

function Countdown() {
  const countdown = useApp((s) => s.countdown);
  if (!countdown) return null;
  return (
    <div
      className="countdown-bar"
      style={{ animation: `shrink ${countdown.secs}s linear forwards` }}
      title="敏感内容将在倒计时结束后从剪贴板清除"
    />
  );
}

export default function App() {
  const view = useApp((s) => s.view);
  const refreshVault = useApp((s) => s.refreshVault);
  const refreshMeta = useApp((s) => s.refreshMeta);
  const loadSettings = useApp((s) => s.loadSettings);
  const bump = useApp((s) => s.bump);
  const toast = useApp((s) => s.toast);
  const vault = useApp((s) => s.vault);
  const settings = useApp((s) => s.settings);

  const [unread, setUnread] = useState(0);
  const [firstNotice, setFirstNotice] = useState(false);
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem("workbench.sidebar.collapsed") === "1",
  );
  const lastActive = useRef(Date.now());

  const toggleSidebar = () => {
    setCollapsed((v) => {
      const next = !v;
      try {
        localStorage.setItem("workbench.sidebar.collapsed", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const refreshUnread = () => {
    api.reminderUnread().then(setUnread).catch(() => undefined);
  };

  // 回到仪表盘时刷新未读数，避免事件丢失导致红点残留
  useEffect(() => {
    if (view === "dashboard") refreshUnread();
  }, [view]);

  // 回退等需要刷新页面的操作后，恢复到刷新前的界面与会话
  useEffect(() => {
    try {
      const savedView = sessionStorage.getItem("pw:resume-view");
      const savedSession = sessionStorage.getItem("pw:resume-session");
      sessionStorage.removeItem("pw:resume-view");
      sessionStorage.removeItem("pw:resume-session");
      if (savedView) useApp.getState().setView(savedView as View);
      if (savedSession) useApp.getState().setAgentSessionId(savedSession);
    } catch {
      /* ignore */
    }
  }, []);

  // 初始化
  useEffect(() => {
    refreshVault();
    loadSettings();
    refreshMeta();
    refreshUnread();
    api
      .clipboardStatus()
      .then((st) => {
        if (st.enabled && !st.notice_seen) setFirstNotice(true);
      })
      .catch(() => undefined);
  }, []);

  // 后端事件
  useEffect(() => {
    const unlisteners: (() => void)[] = [];
    let alive = true;
    const bind = async () => {
      const pairs: [string, (p: BackendEventPayload) => void][] = [
        [
          "vault-locked",
          () => {
            refreshVault();
            useApp.getState().clearCountdown();
            bump("vault");
            toast("保险库已锁定", "info");
          },
        ],
        [
          "data-changed",
          () => {
            bump();
            refreshMeta();
            refreshVault();
            refreshUnread();
          },
        ],
        ["reminders-changed", () => refreshUnread()],
        [
          "pet-open-assistant",
          (p) => {
            const st = useApp.getState();
            if (p?.sessionId) st.setAgentSessionId(p.sessionId);
            st.setView("chat");
            try {
              const w = getCurrentWindow();
              w.show();
              w.unminimize();
              w.setFocus();
            } catch {
              /* ignore */
            }
          },
        ],
        [
          // 桌宠开始/结束一次对话：若用户正停在助手页，切到该会话实时查看，但不弹窗
          "pet-run",
          (p) => {
            const st = useApp.getState();
            if (p?.sessionId) {
              if (p.running) runningSessions.begin(p.sessionId);
              else runningSessions.end(p.sessionId);
            }
            if (p?.running && p?.sessionId && st.view === "chat") {
              st.setAgentSessionId(p.sessionId);
            }
          },
        ],
        [
          "clipboard-changed",
          () => {
            bump("clipboard");
          },
        ],
        ["clipboard-skipped", () => toast("已跳过疑似密码内容", "info")],
        [
          "quick-search",
          (p) => {
            useApp.getState().setSearchSeed(p?.q ?? "");
            try {
              const w = getCurrentWindow();
              w.show();
              w.unminimize();
              w.setFocus();
            } catch {
              /* ignore */
            }
            window.setTimeout(() => {
              window.dispatchEvent(new Event("workbench:focus-search"));
            }, 120);
          },
        ],
      ];
      for (const [name, handler] of pairs) {
        const un = await listen(name, (e) => handler(e.payload as BackendEventPayload));
        if (!alive) {
          un();
          return;
        }
        unlisteners.push(un);
      }
    };
    bind();
    return () => {
      alive = false;
      unlisteners.forEach((u) => u());
    };
  }, []);

  // 快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        window.dispatchEvent(new Event("workbench:focus-search"));
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (mod && e.key.toLowerCase() === "l") {
        e.preventDefault();
        if (useApp.getState().vault.unlocked) {
          doLockVault().then(() => {
            useApp.getState().setView("vault");
          });
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 自动锁定
  useEffect(() => {
    const mark = () => {
      lastActive.current = Date.now();
    };
    const events: (keyof WindowEventMap)[] = ["mousemove", "mousedown", "keydown", "wheel"];
    events.forEach((ev) => window.addEventListener(ev, mark));
    const timer = window.setInterval(() => {
      const st = useApp.getState();
      const minutes = Number(st.settings.auto_lock_minutes || "10");
      if (!st.vault.unlocked || !minutes) return;
      if (Date.now() - lastActive.current >= minutes * 60000) {
        doLockVault().then(() => {
          st.clearCountdown();
          if (st.view === "vault") st.setView("vault");
        });
      }
    }, 15000);
    return () => {
      events.forEach((ev) => window.removeEventListener(ev, mark));
      window.clearInterval(timer);
    };
  }, []);

  // 解锁后重置活动计时
  useEffect(() => {
    if (vault.unlocked) lastActive.current = Date.now();
  }, [vault.unlocked]);

  // 锁定时若正在保险库页面，回到锁屏（Vault 组件内部处理）
  const vaultLocked = vault.initialized && !vault.unlocked;
  useEffect(() => {
    if (vaultLocked) {
      useApp.getState().clearCountdown();
      useApp.getState().setActiveNoteId(null);
    }
  }, [vaultLocked]);

  // 防截屏只作用于解锁后的保险库页面，避免其他页面在截图时被整窗排除
  useEffect(() => {
    const protect = settings.screenshot_protect === "true" && view === "vault" && vault.unlocked;
    try {
      const wv = getCurrentWebviewWindow() as unknown as {
        setContentProtected?: (v: boolean) => Promise<void>;
      };
      wv.setContentProtected?.(protect);
    } catch {
      /* ignore */
    }
  }, [settings.screenshot_protect, view, vault.unlocked]);

  const closeNotice = async (disable: boolean) => {
    try {
      await api.clipboardNoteSeen();
      if (disable) {
        await api.clipboardSetEnabled(false, false);
        toast("已关闭剪贴板历史", "info");
      }
    } catch {
      /* ignore */
    }
    setFirstNotice(false);
    bump("clipboard");
  };

  return (
    <div className={`app ${collapsed ? "collapsed" : ""}`}>
      <TopBar />
      <Sidebar collapsed={collapsed} onToggle={toggleSidebar} />
      <main className="main">
        <CurrentPage unread={unread} />
      </main>
      <Countdown />
      <Toasts />
      <TooltipLayer />

      {firstNotice && (
        <Modal
          title="剪贴板历史说明"
          onClose={() => closeNotice(false)}
          footer={
            <>
              <button className="btn danger" onClick={() => closeNotice(true)}>
                关闭剪贴板历史
              </button>
              <button className="btn primary" onClick={() => closeNotice(false)}>
                我知道了
              </button>
            </>
          }
        >
          <div className="notice warn" style={{ marginBottom: 12 }}>
            <div>
              剪贴板历史位于<strong>普通区，不加密</strong>，以明文保存在本机数据库中。
            </div>
          </div>
          <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13, lineHeight: 1.9, color: "var(--ink-2)" }}>
            <li>仅记录文本，最多保留最近 100 条、不超过 24 小时。</li>
            <li>来自保险库的复制永远不会被记录。</li>
            <li>疑似密码或密钥的内容会被自动跳过。</li>
            <li>可随时暂停记录或关闭本功能。</li>
          </ul>
        </Modal>
      )}
    </div>
  );
}
