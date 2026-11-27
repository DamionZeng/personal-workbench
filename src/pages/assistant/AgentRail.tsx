import { Activity } from "lucide-react";

/** 右侧运行状态栏（仅独立页面模式下显示） */
export function AgentRail({
  statusText,
  running,
  toolCount,
  sessionTitle,
  turnCount,
}: {
  statusText: string;
  running: boolean;
  toolCount: number;
  sessionTitle: string;
  turnCount: number;
}) {
  return (
    <aside className="agent-rail">
      <div className="agent-rail-block">
        <div className="agent-rail-title">
          <Activity size={13} />
          运行状态
        </div>
        <div className={`agent-status ${running ? "busy" : ""}`}>{statusText}</div>
        <div className="agent-rail-sub">已执行工具 {toolCount} 次</div>
      </div>
      <div className="agent-rail-block">
        <div className="agent-rail-title">当前会话</div>
        <div className="agent-rail-sub">{sessionTitle}</div>
        <div className="agent-rail-sub">{turnCount} 轮对话</div>
      </div>
      <div className="agent-rail-tip">
        危险操作会在执行前询问；勾选「始终允许」后可在本机记住该工具。
      </div>
    </aside>
  );
}
