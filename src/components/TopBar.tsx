import { useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AlarmClock,
  ArrowRight,
  CheckSquare,
  ClipboardList,
  Clock,
  Copy,
  FolderOpen,
  KeyRound,
  Lock,
  Minus,
  Moon,
  Search,
  Square,
  StickyNote,
  Sun,
  Table2,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { SearchResults } from "../types";

type ResizeDir =
  | "North"
  | "South"
  | "East"
  | "West"
  | "NorthEast"
  | "NorthWest"
  | "SouthEast"
  | "SouthWest";

const RESIZE_HANDLES: { dir: ResizeDir; cls: string }[] = [
  { dir: "North", cls: "rh-n" },
  { dir: "South", cls: "rh-s" },
  { dir: "East", cls: "rh-e" },
  { dir: "West", cls: "rh-w" },
  { dir: "NorthEast", cls: "rh-ne" },
  { dir: "NorthWest", cls: "rh-nw" },
  { dir: "SouthEast", cls: "rh-se" },
  { dir: "SouthWest", cls: "rh-sw" },
];

interface Row {
  key: string;
  group: string;
  title: string;
  sub?: string;
  icon: React.ReactNode;
  action: () => void;
}

export function TopBar() {
  const setView = useApp((s) => s.setView);
  const setActiveNoteId = useApp((s) => s.setActiveNoteId);
  const setFocusTaskId = useApp((s) => s.setFocusTaskId);
  const toast = useApp((s) => s.toast);
  const theme = useApp((s) => s.settings.theme) || "system";
  const updateSetting = useApp((s) => s.updateSetting);

  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [res, setRes] = useState<SearchResults | null>(null);
  const [history, setHistory] = useState<{ id: string; query: string }[]>([]);
  const [cursor, setCursor] = useState(0);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [maximized, setMaximized] = useState(false);
  const [dark, setDark] = useState(
    () => document.documentElement.getAttribute("data-theme") === "dark",
  );

  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  // 跟随主题设置同步图标状态
  useEffect(() => {
    setDark(document.documentElement.getAttribute("data-theme") === "dark");
  }, [theme]);

  // 监听窗口最大化状态
  useEffect(() => {
    let un: (() => void) | undefined;
    try {
      const win = getCurrentWindow();
      const sync = () => {
        win.isMaximized().then(setMaximized).catch(() => undefined);
      };
      sync();
      win
        .onResized(sync)
        .then((f) => {
          un = f;
        })
        .catch(() => undefined);
    } catch {
      /* 非 Tauri 环境忽略 */
    }
    return () => un?.();
  }, []);

  // 打开搜索（Ctrl+K / 快速搜索窗口触发）
  useEffect(() => {
    const focusSearch = () => {
      const seed = useApp.getState().searchSeed;
      if (seed) {
        setQ(seed);
        useApp.getState().setSearchSeed("");
      }
      setOpen(true);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    };
    window.addEventListener("workbench:focus-search", focusSearch);
    return () => window.removeEventListener("workbench:focus-search", focusSearch);
  }, []);

  useEffect(() => {
    api.searchHistory().then(setHistory).catch(() => undefined);
  }, []);

  // 防抖搜索
  useEffect(() => {
    let alive = true;
    if (!q.trim()) {
      setRes(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const r = await api.search(q.trim());
        if (alive) {
          setRes(r);
          setCursor(0);
          setExpanded([]);
        }
      } catch {
        /* ignore */
      }
    }, 160);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [q]);

  // 点击外部收起结果
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const go = (view: Parameters<typeof setView>[0]) => {
    setView(view);
    setOpen(false);
  };

  const rows = useMemo(() => {
    const list: Row[] = [];
    if (!res) return list;
    const term = q.trim();
    res.tasks.forEach((t) =>
      list.push({
        key: `task-${t.id}`,
        group: "任务",
        title: t.title,
        sub: t.snippet ?? undefined,
        icon: <CheckSquare size={15} />,
        action: () => {
          setFocusTaskId(t.id);
          go("tasks");
        },
      }),
    );
    res.notes.forEach((n) =>
      list.push({
        key: `note-${n.id}`,
        group: "备忘",
        title: n.title || "无标题",
        sub: n.snippet ?? undefined,
        icon: <StickyNote size={15} />,
        action: () => {
          setActiveNoteId(n.id);
          go("notes");
        },
      }),
    );
    res.sheets.forEach((s) =>
      list.push({
        key: `sheet-${s.id}`,
        group: "表格",
        title: s.title,
        sub: s.snippet ?? `${s.row_count} 行`,
        icon: <Table2 size={15} />,
        action: () => {
          useApp.getState().setResourceSeed({ tab: "sheets", id: s.id, q: term });
          go("resources");
        },
      }),
    );
    res.files.forEach((f) =>
      list.push({
        key: `file-${f.id}`,
        group: "文件",
        title: f.name,
        sub: f.snippet ?? f.path,
        icon: <FolderOpen size={15} />,
        action: () => {
          useApp.getState().setResourceSeed({ tab: "files", q: f.name });
          go("resources");
        },
      }),
    );
    res.vault.forEach((v) =>
      list.push({
        key: `vault-${v.id}`,
        group: "保险库",
        title: v.title,
        sub: v.real_title ? "解锁后可查看完整标题" : undefined,
        icon: <KeyRound size={15} />,
        action: () => go("vault"),
      }),
    );
    res.expiry.forEach((e) =>
      list.push({
        key: `expiry-${e.id}`,
        group: "到期",
        title: e.title,
        sub: e.date,
        icon: <AlarmClock size={15} />,
        action: () => go("expiry"),
      }),
    );
    res.clipboard.forEach((c) =>
      list.push({
        key: `clip-${c.id}`,
        group: "剪贴板",
        title: c.title,
        sub: c.snippet ?? undefined,
        icon: <ClipboardList size={15} />,
        action: () => go("clipboard"),
      }),
    );
    res.tags.forEach((t) =>
      list.push({
        key: `tag-${t.id}`,
        group: "标签",
        title: `#${t.name}`,
        icon: <TagIcon size={15} />,
        action: () => {
          toast(`标签：${t.name}`, "info");
          go("tasks");
        },
      }),
    );
    return list;
  }, [res, q]);

  const groups = useMemo(() => {
    const out: { name: string; rows: Row[] }[] = [];
    rows.forEach((r) => {
      const last = out[out.length - 1];
      if (last && last.name === r.group) last.rows.push(r);
      else out.push({ name: r.group, rows: [r] });
    });
    return out;
  }, [rows]);

  const visibleGroups = groups.map((g) => ({
    ...g,
    shown: expanded.includes(g.name) ? g.rows : g.rows.slice(0, 5),
  }));
  const flatRows = visibleGroups.flatMap((g) => g.shown);

  const commit = (row: Row) => {
    const term = q.trim();
    if (term) api.searchHistoryAdd(term).catch(() => undefined);
    row.action();
    setOpen(false);
    setQ("");
  };

  const createTask = async () => {
    const term = q.trim();
    if (!term) return;
    try {
      await api.taskCreate({ title: term });
      useApp.getState().bump("tasks");
      toast("已创建任务", "success");
      setView("tasks");
      setOpen(false);
      setQ("");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const createNote = async () => {
    const term = q.trim();
    if (!term) return;
    try {
      const n = await api.noteCreate(`# ${term}\n\n`);
      useApp.getState().bump("notes");
      useApp.getState().setActiveNoteId(n.id);
      toast("已创建备忘", "success");
      setView("notes");
      setOpen(false);
      setQ("");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (q) setQ("");
      else {
        setOpen(false);
        inputRef.current?.blur();
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setCursor((c) => Math.min(c + 1, Math.max(flatRows.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === "Enter") {
      if (flatRows[cursor]) commit(flatRows[cursor]);
    }
  };

  const minimize = () => {
    try {
      getCurrentWindow().minimize().catch(() => undefined);
    } catch {
      /* ignore */
    }
  };
  const toggleMax = () => {
    try {
      getCurrentWindow().toggleMaximize().catch(() => undefined);
    } catch {
      /* ignore */
    }
  };
  const closeWin = () => {
    try {
      getCurrentWindow().close().catch(() => undefined);
    } catch {
      /* ignore */
    }
  };
  const startResize = (dir: ResizeDir) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      getCurrentWindow().startResizeDragging(dir).catch(() => undefined);
    } catch {
      /* ignore */
    }
  };

  const toggleTheme = () => {
    const next = dark ? "light" : "dark";
    updateSetting("theme", next).catch((e) => toast(String(e), "error"));
  };

  return (
    <>
      <header className="topbar">
        <div className="topbar-side" data-tauri-drag-region />

        <div className="topbar-search-wrap" ref={wrapRef}>
          <div className={`topbar-search ${focused ? "focused" : ""}`}>
            <Search size={15} />
            <input
              ref={inputRef}
              value={q}
              placeholder="搜索任务、备忘、表格、文件、保险库…"
              onChange={(e) => {
                setQ(e.target.value);
                setOpen(true);
              }}
              onFocus={() => {
                setFocused(true);
                setOpen(true);
              }}
              onBlur={() => setFocused(false)}
              onKeyDown={onKeyDown}
            />
            {q ? (
              <button
                className="topbar-clear"
                title="清空"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQ("");
                  inputRef.current?.focus();
                }}
              >
                <X size={13} />
              </button>
            ) : (
              <kbd>Ctrl K</kbd>
            )}
          </div>

          {open && (
            <div className="topbar-results">
              {!q.trim() && (
                <div>
                  {history.length > 0 ? (
                    <>
                      <div className="palette-group row">
                        <span>最近搜索</span>
                        <button
                          className="icon-btn"
                          style={{ width: 20, height: 20, marginLeft: "auto" }}
                          title="清空搜索历史"
                          onClick={async () => {
                            await api.searchHistoryClear();
                            setHistory([]);
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                      {history.map((h) => (
                        <div key={h.id} className="palette-item" onClick={() => setQ(h.query)}>
                          <Clock size={14} />
                          <span className="t">{h.query}</span>
                          <button
                            className="icon-btn"
                            style={{ width: 20, height: 20 }}
                            title="删除这条历史"
                            onClick={async (e) => {
                              e.stopPropagation();
                              await api.searchHistoryDelete(h.id);
                              setHistory((list) => list.filter((x) => x.id !== h.id));
                            }}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      ))}
                    </>
                  ) : (
                    <div className="palette-empty">输入关键词，直接在这里搜索全部内容。</div>
                  )}
                </div>
              )}

              {q.trim() && res && (
                <>
                  {res.vault_locked && (
                    <div className="notice accent" style={{ margin: "8px 8px 4px" }}>
                      <Lock size={14} style={{ marginTop: 2 }} />
                      <span>
                        保险库已锁定，{res.vault_count} 条敏感记录未参与搜索。
                        <a style={{ marginLeft: 6, cursor: "pointer" }} onClick={() => go("vault")}>
                          去解锁
                        </a>
                      </span>
                    </div>
                  )}
                  {flatRows.length === 0 && (
                    <div className="palette-empty">
                      没有匹配结果
                      <div className="row" style={{ justifyContent: "center", gap: 8, marginTop: 10 }}>
                        <button className="btn sm" onClick={createTask}>
                          创建任务「{q.trim()}」
                        </button>
                        <button className="btn sm" onClick={createNote}>
                          创建备忘「{q.trim()}」
                        </button>
                        {res.vault_locked && (
                          <button className="btn sm" onClick={() => go("vault")}>
                            在保险库中搜索
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {visibleGroups.map((g) => (
                    <div key={g.name}>
                      <div className="palette-group">{g.name}</div>
                      {g.shown.map((row) => {
                        const i = flatRows.indexOf(row);
                        return (
                          <div
                            key={row.key}
                            className={`palette-item ${i === cursor ? "active" : ""}`}
                            onMouseEnter={() => setCursor(i)}
                            onClick={() => commit(row)}
                          >
                            <span style={{ color: "var(--ink-3)", display: "grid", placeItems: "center" }}>
                              {row.icon}
                            </span>
                            <span className="t">{row.title}</span>
                            {row.sub && <span className="s">{row.sub}</span>}
                            <ArrowRight size={13} style={{ color: "var(--ink-3)" }} />
                          </div>
                        );
                      })}
                      {g.rows.length > 5 && !expanded.includes(g.name) && (
                        <div
                          className="palette-more"
                          onClick={() => setExpanded((list) => [...list, g.name])}
                        >
                          展开全部 {g.rows.length} 条
                        </div>
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          )}
        </div>

        <div className="topbar-right">
          <button
            className="topbar-btn"
            onClick={toggleTheme}
            title={dark ? "切换到浅色模式" : "切换到深色模式"}
          >
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <div className="win-controls">
            <button className="win-btn" onClick={minimize} title="最小化">
              <Minus size={15} />
            </button>
            <button className="win-btn" onClick={toggleMax} title={maximized ? "还原" : "最大化"}>
              {maximized ? <Copy size={12} /> : <Square size={12} />}
            </button>
            <button className="win-btn close" onClick={closeWin} title="关闭">
              <X size={15} />
            </button>
          </div>
        </div>
      </header>

      <div className="resize-frame" aria-hidden>
        {RESIZE_HANDLES.map((h) => (
          <div key={h.cls} className={`rh ${h.cls}`} onPointerDown={startResize(h.dir)} />
        ))}
      </div>
    </>
  );
}
