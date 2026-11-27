import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  AlarmClock,
  Bot,
  CheckSquare,
  ChevronsLeft,
  ChevronsRight,
  ClipboardList,
  FolderOpen,
  KeyRound,
  LayoutDashboard,
  Lock,
  Puzzle,
  Settings,
  StickyNote,
  Unlock,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useApp } from "../store";
import type { View } from "../types";

function AnalogClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const sec = now.getSeconds();
  const min = now.getMinutes() + sec / 60;
  const hour = (now.getHours() % 12) + min / 60;

  return (
    <div className="clock-wrap">
      <svg className="clock-svg" viewBox="0 0 100 100" aria-label="当前时间">
        <circle className="clock-face" cx="50" cy="50" r="45" />
        {Array.from({ length: 12 }).map((_, i) => {
          const a = (i * Math.PI) / 6;
          const major = i % 3 === 0;
          const r1 = major ? 35 : 37.5;
          return (
            <line
              key={i}
              className={`clock-tick ${major ? "major" : ""}`}
              x1={50 + Math.sin(a) * r1}
              y1={50 - Math.cos(a) * r1}
              x2={50 + Math.sin(a) * 41.5}
              y2={50 - Math.cos(a) * 41.5}
            />
          );
        })}
        <line
          className="clock-hand hour"
          x1="50"
          y1="54"
          x2="50"
          y2="31"
          transform={`rotate(${hour * 30} 50 50)`}
        />
        <line
          className="clock-hand min"
          x1="50"
          y1="56"
          x2="50"
          y2="23"
          transform={`rotate(${min * 6} 50 50)`}
        />
        <line
          className="clock-hand sec"
          x1="50"
          y1="60"
          x2="50"
          y2="20"
          transform={`rotate(${sec * 6} 50 50)`}
        />
        <circle className="clock-pin" cx="50" cy="50" r="2.8" />
      </svg>
    </div>
  );
}

const ITEMS: { key: View; label: string; icon: LucideIcon }[] = [
  { key: "dashboard", label: "仪表盘", icon: LayoutDashboard },
  { key: "chat", label: "助手", icon: Bot },
  { key: "plugins", label: "插件", icon: Puzzle },
  { key: "tasks", label: "任务", icon: CheckSquare },
  { key: "notes", label: "备忘", icon: StickyNote },
  { key: "expiry", label: "到期与订阅", icon: AlarmClock },
  { key: "resources", label: "资料", icon: FolderOpen },
  { key: "vault", label: "保险库", icon: KeyRound },
  { key: "clipboard", label: "剪贴板", icon: ClipboardList },
];

export function Sidebar({
  collapsed,
  onToggle,
}: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  const view = useApp((s) => s.view);
  const setView = useApp((s) => s.setView);
  const vault = useApp((s) => s.vault);
  const settings = useApp((s) => s.settings);
  const profileName = (settings.profile_name ?? "").trim() || "Damion";
  const avatarPath = settings.profile_avatar ?? "";

  return (
    <aside className="sidebar">
      <div className="brand">
        <AnalogClock />
      </div>

      <nav className="nav">
        {ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.key;
          return (
            <button
              key={item.key}
              className={`nav-item ${active ? "active" : ""}`}
              onClick={() => setView(item.key)}
              title={collapsed ? item.label : undefined}
            >
              <Icon size={16} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        <button
          className="side-toggle"
          onClick={onToggle}
          aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
        >
          {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
        </button>
        <div
          className={`vault-pill ${vault.unlocked ? "unlocked" : "locked"}`}
          onClick={() => setView("vault")}
          title={vault.unlocked ? "保险库已解锁" : "保险库已锁定"}
        >
          <span className="state" />
          {vault.unlocked ? <Unlock size={13} /> : <Lock size={13} />}
          <span className="label">{vault.unlocked ? "已解锁" : vault.initialized ? "已锁定" : "未设置"}</span>
        </div>
        <div className="side-user">
          <div className="avatar">
            {avatarPath ? (
              <img src={convertFileSrc(avatarPath)} alt="" />
            ) : (
              profileName.slice(0, 1).toUpperCase()
            )}
          </div>
          <div className="grow">
            <div className="nm">{profileName}</div>
          </div>
          <button className="icon-btn" title="设置" onClick={() => setView("settings")}>
            <Settings size={14} />
          </button>
        </div>
      </div>
    </aside>
  );
}
