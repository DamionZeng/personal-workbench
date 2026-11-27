import { useEffect, useState } from "react";
import { Clipboard as ClipboardIcon, Copy, Pin, PinOff, Play, Search, Trash2 } from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { ClipboardItem } from "../types";
import { cn, relativeTime, useDebounced } from "../utils";
import { Confirm, Modal, Switch } from "../components/Common";

type Status = {
  enabled: boolean;
  paused_until: string;
  paused: boolean;
  notice_seen: boolean;
  count: number;
  clear_secs: number;
};

export function ClipboardPage() {
  const clipboardVersion = useApp((s) => s.versions.clipboard);
  const bump = useApp((s) => s.bump);
  const toast = useApp((s) => s.toast);
  const [status, setStatus] = useState<Status | null>(null);
  const [items, setItems] = useState<ClipboardItem[]>([]);
  const [qInput, setQInput] = useState("");
  const q = useDebounced(qInput);
  const [confirmClear, setConfirmClear] = useState(false);
  const [askDisable, setAskDisable] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);

  const load = async () => {
    try {
      const [st, list] = await Promise.all([api.clipboardStatus(), api.clipboardList(q.trim() || undefined)]);
      setStatus(st);
      setItems(list);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  useEffect(() => {
    load();
  }, [q, clipboardVersion]);

  const enable = async (on: boolean) => {
    if (!on) {
      setAskDisable(true);
      return;
    }
    await api.clipboardSetEnabled(true, false);
    bump("clipboard");
    toast("剪贴板历史已开启", "success");
  };

  const pauseFor = async (minutes: number) => {
    setPauseOpen(false);
    await api.clipboardPause(minutes);
    bump("clipboard");
    toast(`已暂停记录 ${minutes >= 480 ? "到今日结束" : `${minutes} 分钟`}`, "info");
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>
            剪贴板历史
            <span className="count-pill">{items.length}</span>
          </h1>
        </div>
        <div className="head-actions">
          <div className="switch-cluster">
            <Switch on={status?.enabled ?? false} onChange={enable} />
            <span className="tiny">{status?.enabled ? "记录中" : "已关闭"}</span>
          </div>
          <button className="btn danger" onClick={() => setConfirmClear(true)} disabled={items.length === 0}>
            <Trash2 size={14} /> 清空
          </button>
        </div>
      </div>

      <div className="page-body">
        <div className="clip-toolbar">
          <div className="clip-search">
            <Search size={14} style={{ position: "absolute", left: 11, top: 11, color: "var(--ink-3)" }} />
            <input
              className="input"
              style={{ paddingLeft: 32 }}
              placeholder="搜索剪贴板"
              value={qInput}
              onChange={(e) => setQInput(e.target.value)}
            />
          </div>
          <div className="spacer" />
          {status?.paused ? (
            <div className="notice warn" style={{ margin: 0, padding: "5px 10px" }}>
              <span>
                暂停中{status.paused_until ? ` · ${status.paused_until.slice(5, 16)} 恢复` : ""}
              </span>
              <button
                className="btn sm"
                onClick={async () => {
                  await api.clipboardResume();
                  bump("clipboard");
                  toast("已恢复记录", "success");
                }}
              >
                <Play size={12} /> 恢复
              </button>
            </div>
          ) : (
            <div style={{ position: "relative" }}>
              <button className="btn" onClick={() => setPauseOpen(!pauseOpen)} disabled={!status?.enabled}>
                暂停记录
              </button>
              {pauseOpen && (
                <div className="menu" style={{ position: "absolute", top: 38, right: 0, zIndex: 30 }}>
                  <button onClick={() => pauseFor(15)}>15 分钟</button>
                  <button onClick={() => pauseFor(60)}>1 小时</button>
                  <button
                    onClick={() => {
                      const now = new Date();
                      const end = new Date(now);
                      end.setHours(24, 0, 0, 0);
                      pauseFor(Math.max(1, Math.round((end.getTime() - now.getTime()) / 60000)));
                    }}
                  >
                    今天不再记录
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {items.length === 0 ? (
          <div className="clip-empty">
            <div className="clip-empty-ico">
              <ClipboardIcon size={20} />
            </div>
            <p>暂无记录</p>
            <span className="tiny muted">
              {status?.enabled ? "复制文本后自动保存" : "记录已关闭"}
            </span>
          </div>
        ) : (
          <div className="clip-grid">
            {items.map((it) => (
              <div key={it.id} className={cn("card clip-card", it.pinned === 1 && "pinned")}>
                <div className="clip-content">{it.content}</div>
                <div className="row" style={{ marginTop: 10 }}>
                  <span className="tiny muted">{relativeTime(it.created_at)}</span>
                  {it.truncated === 1 && <span className="badge">已截断</span>}
                  <span className="grow" />
                  <button
                    className="icon-btn"
                    title="复制"
                    onClick={async () => {
                      await api.clipboardCopy(it.id);
                      toast("已复制到剪贴板", "success");
                    }}
                  >
                    <Copy size={14} />
                  </button>
                  <button
                    className="icon-btn"
                    title={it.pinned ? "取消固定" : "固定（最多 20 条）"}
                    onClick={async () => {
                      try {
                        await api.clipboardPin(it.id, it.pinned !== 1);
                        bump("clipboard");
                      } catch (e) {
                        toast(String(e), "error");
                      }
                    }}
                  >
                    {it.pinned ? <PinOff size={14} /> : <Pin size={14} />}
                  </button>
                  <button
                    className="icon-btn danger"
                    title="删除"
                    onClick={async () => {
                      await api.clipboardDelete(it.id);
                      bump("clipboard");
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {confirmClear && (
        <Confirm
          title="清空剪贴板历史"
          message="将删除全部剪贴板记录（包括固定项），此操作不可撤销。"
          confirmText="清空"
          danger
          onClose={() => setConfirmClear(false)}
          onConfirm={async () => {
            await api.clipboardClear();
            bump("clipboard");
            toast("已清空未固定记录", "info");
          }}
        />
      )}

      {askDisable && (
        <Modal
          title="关闭剪贴板历史"
          sub="请选择如何处理已有记录"
          onClose={() => setAskDisable(false)}
          footer={
            <>
              <button
                className="btn"
                onClick={async () => {
                  await api.clipboardSetEnabled(false, false);
                  setAskDisable(false);
                  bump("clipboard");
                  toast("已关闭，已有记录保留", "info");
                }}
              >
                关闭并保留
              </button>
              <button
                className="btn danger"
                onClick={async () => {
                  await api.clipboardSetEnabled(false, true);
                  setAskDisable(false);
                  bump("clipboard");
                  toast("已关闭并清空记录", "info");
                }}
              >
                关闭并清空
              </button>
            </>
          }
        >
          <div className="notice warn">
            <ClipboardIcon size={15} style={{ marginTop: 2 }} />
            <span>关闭后不再记录新的剪贴板内容。固定记录可另选保留。</span>
          </div>
        </Modal>
      )}
    </div>
  );
}
