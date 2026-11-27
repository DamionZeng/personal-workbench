import { ChevronDown, Loader2, Plus, Trash2 } from "lucide-react";
import type { AgentSessionRow } from "../../types";

export interface SessionGroup {
  key: string;
  label: string;
  items: AgentSessionRow[];
}

/** 左侧会话列表：robo 固定在第一行，其余按日期分组 */
export function SessionSidebar({
  sessions,
  roboSession,
  groups,
  sessionId,
  busy,
  runningIds,
  folded,
  editingId,
  titleDraft,
  onToggleGroup,
  onSwitch,
  onStartRename,
  onTitleDraft,
  onCommitRename,
  onCancelRename,
  onRequestDelete,
  onNew,
}: {
  sessions: AgentSessionRow[];
  roboSession: AgentSessionRow | null;
  groups: SessionGroup[];
  sessionId: string | null;
  busy: boolean;
  runningIds: ReadonlySet<string>;
  folded: Record<string, boolean>;
  editingId: string | null;
  titleDraft: string;
  onToggleGroup: (key: string) => void;
  onSwitch: (id: string) => void;
  onStartRename: (session: AgentSessionRow) => void;
  onTitleDraft: (value: string) => void;
  onCommitRename: (id: string) => void;
  onCancelRename: () => void;
  onRequestDelete: (session: AgentSessionRow) => void;
  onNew: () => void;
}) {
  const renderSession = (s: AgentSessionRow) => (
    <div
      key={s.id}
      className={`agent-session-item ${s.id === sessionId ? "on" : ""}${
        s.title === "robo" ? " robo" : ""
      }`}
      onClick={() => {
        if (busy || s.id === sessionId) return;
        onSwitch(s.id);
      }}
      onDoubleClick={() => onStartRename(s)}
    >
      {editingId === s.id ? (
        <input
          className="agent-session-input"
          value={titleDraft}
          autoFocus
          onChange={(e) => onTitleDraft(e.target.value)}
          onBlur={() => onCommitRename(s.id)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onCommitRename(s.id);
            if (e.key === "Escape") onCancelRename();
          }}
        />
      ) : (
        <>
          {runningIds.has(s.id) && (
            <Loader2 size={12} className="tool-spin agent-session-spin" />
          )}
          <span className="agent-session-title">{s.title}</span>
        </>
      )}
      <button
        className="agent-session-del"
        title="删除会话"
        onClick={(e) => {
          e.stopPropagation();
          onRequestDelete(s);
        }}
      >
        <Trash2 size={12} />
      </button>
    </div>
  );

  return (
    <aside className="agent-sessions">
      <div className="agent-sessions-head">
        <span>会话</span>
        <button className="icon-btn" title="新建会话" onClick={onNew} disabled={busy}>
          <Plus size={14} />
        </button>
      </div>
      <div className="agent-session-list">
        {sessions.length === 0 && <div className="agent-session-empty">还没有会话</div>}
        {roboSession && renderSession(roboSession)}
        {groups.map((g) => {
          const closed = !!folded[g.key];
          return (
            <div key={g.key} className="agent-session-group">
              <button
                className="agent-session-group-head"
                onClick={() => onToggleGroup(g.key)}
              >
                <ChevronDown size={12} className={closed ? "closed" : ""} />
                <span>{g.label}</span>
                <span className="agent-session-group-count">{g.items.length}</span>
              </button>
              {!closed && g.items.map(renderSession)}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
