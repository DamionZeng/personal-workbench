import { ShieldAlert } from "lucide-react";
import type { ToolRun } from "../agent/types";

const LABELS: Record<string, string> = {
  delete_task: "删除任务",
  delete_note: "删除备忘",
  delete_file: "删除文件索引",
  screenshot: "截取屏幕",
  run_shell: "执行 PowerShell 命令",
};

const RISK_LABEL: Record<string, string> = {
  safe: "只读",
  write: "会修改数据",
  dangerous: "高风险",
};

function commandOf(run: ToolRun): string {
  const cmd = run.args?.command;
  return typeof cmd === "string" ? cmd : "";
}

function scopeOf(run: ToolRun): string {
  const candidates = ["path", "scope", "cwd", "url", "target", "id", "row_id", "table_id"];
  for (const key of candidates) {
    const value = run.args?.[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

export function AgentApproval({
  run,
  onDecide,
}: {
  run: ToolRun;
  onDecide: (allow: boolean, always: boolean) => void;
}) {
  const label = LABELS[run.name] ?? run.name;
  const danger = run.risk === "dangerous";
  const command = commandOf(run);
  const scope = scopeOf(run);
  return (
    <div className="agent-approval">
      <div className="aa-head">
        <ShieldAlert size={15} />
        <span>需要你确认：{label}</span>
        {run.risk && <span className={`aa-risk ${run.risk}`}>{RISK_LABEL[run.risk]}</span>}
      </div>
      {run.reason && <div className="aa-reason">{run.reason}</div>}
      {command ? (
        <pre className="aa-args">{command}</pre>
      ) : (
        <pre className="aa-args">{JSON.stringify(run.args ?? {}, null, 2)}</pre>
      )}
      {scope && scope !== command && <div className="aa-scope">影响范围：{scope}</div>}
      {(run.name === "run_shell" || run.name.startsWith("mcp__") || danger) && (
        <div className="aa-warn">
          该操作可能修改外部文件或系统状态，回退对话时无法恢复，请确认影响范围。
        </div>
      )}
      <div className="aa-actions">
        <button className="btn" onClick={() => onDecide(false, false)}>
          拒绝
        </button>
        <button className="btn primary" onClick={() => onDecide(true, false)}>
          允许一次
        </button>
        {!danger && (
          <button className="btn" onClick={() => onDecide(true, true)}>
            始终允许此工具
          </button>
        )}
      </div>
    </div>
  );
}
