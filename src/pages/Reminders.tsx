import { useEffect, useState } from "react";
import { AlarmClock, Bell, BellRing, CheckCheck, KeyRound, SquareCheck, Trash2 } from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { Reminder } from "../types";
import { cn, fmtDateTime, relativeTime } from "../utils";
import { Empty } from "../components/Common";

const TABS = [
  { key: "all", label: "全部" },
  { key: "unread", label: "未读" },
  { key: "task", label: "任务" },
  { key: "vault", label: "保险库" },
  { key: "expiry", label: "到期" },
];

const TYPE_LABEL: Record<string, string> = {
  task: "任务",
  vault: "保险库",
  expiry: "到期项",
};

export function Reminders() {
  const [tab, setTab] = useState("all");
  const [items, setItems] = useState<Reminder[]>([]);
  const dataVersion = useApp((s) => s.dataVersion);
  const bump = useApp((s) => s.bump);
  const setView = useApp((s) => s.setView);
  const setFocusTaskId = useApp((s) => s.setFocusTaskId);
  const toast = useApp((s) => s.toast);

  const load = async () => {
    try {
      const res = await api.reminders({
        unread_only: tab === "unread",
        kind: ["task", "vault", "expiry"].includes(tab) ? tab : "all",
      });
      setItems(res);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  useEffect(() => {
    load();
  }, [tab, dataVersion]);

  const open = async (r: Reminder) => {
    if (!r.read) {
      await api.reminderRead(r.id);
      bump();
    }
    if (r.record_type === "task") {
      setFocusTaskId(r.record_id);
      setView("tasks");
    } else if (r.record_type === "vault") {
      setView("vault");
    } else {
      setView("expiry");
    }
  };

  const unread = items.filter((r) => !r.read).length;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>提醒中心</h1>
          <p>{unread > 0 ? `${unread} 条未读提醒` : "没有未读提醒"}</p>
        </div>
        <div className="spacer" />
        <button
          className="btn"
          onClick={async () => {
            await api.reminderReadAll();
            bump();
            toast("已全部标记为已读", "success");
          }}
        >
          <CheckCheck size={14} /> 全部已读
        </button>
      </div>

      <div className="page-body">
        <div className="seg" style={{ marginBottom: 14 }}>
          {TABS.map((t) => (
            <button key={t.key} className={tab === t.key ? "on" : ""} onClick={() => setTab(t.key)}>
              {t.label}
            </button>
          ))}
        </div>

        {items.length === 0 ? (
          <Empty title="暂无提醒" hint="任务、保险库与到期项到点后会出现在这里" />
        ) : (
          <div className="card reminder-list" style={{ padding: 0 }}>
            {items.map((r) => (
              <div key={r.id} className={cn("reminder-row", !r.read && "unread")} onClick={() => open(r)}>
                <div className="reminder-ico">
                  {r.record_type === "vault" ? (
                    <KeyRound size={15} />
                  ) : r.record_type === "task" ? (
                    <SquareCheck size={15} />
                  ) : (
                    <AlarmClock size={15} />
                  )}
                </div>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 6 }}>
                    {!r.read && <span className="dot" />}
                    <span style={{ fontWeight: r.read ? 400 : 600, fontSize: 13.5 }}>{r.title}</span>
                    <span className="badge">{TYPE_LABEL[r.record_type] ?? r.record_type}</span>
                    {r.generic && r.record_type === "vault" && <span className="badge warn">标题已加密</span>}
                  </div>
                  <div className="tiny muted" style={{ marginTop: 2 }}>
                    {fmtDateTime(r.due_at)} · {relativeTime(r.due_at)}
                  </div>
                </div>
                <button
                  className="icon-btn danger"
                  title="删除提醒"
                  onClick={async (e) => {
                    e.stopPropagation();
                    await api.reminderDelete(r.id);
                    bump();
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="notice" style={{ marginTop: 16 }}>
          <BellRing size={14} style={{ marginTop: 2 }} />
          <span>
            免打扰时段内不发送系统通知，提醒仍会保留在列表中。
          </span>
        </div>
      </div>
    </div>
  );
}
