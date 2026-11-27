import { ShieldAlert } from "lucide-react";
import type { ToolRun } from "../agent/types";

const LABELS: Record<string, string> = {
  delete_task: "删除任务",
  delete_note: "删除备忘",
  delete_file: "删除文件索引",
  screenshot: "截取屏幕",
  run_shell: "执行 PowerShell 命令",
};

export function AgentApproval({
  run,
  onDecide,
}: {
  run: ToolRun;
  onDecide: (allow: boolean, always: boolean) => void;
}) {
  const label = LABELS[run.name] ?? run.name;
  return (
    <div className="agent-approval">
      <div className="aa-head">
        <ShieldAlert size={15} />
        <span>需要你确认：{label}</span>
      </div>
      <pre className="aa-args">{JSON.stringify(run.args ?? {}, null, 2)}</pre>
      {(run.name === "run_shell" || run.name.startsWith("mcp__")) && (
        <div className="aa-warn">
          该操作可能修改外部文件或系统状态，回退对话时无法恢复，请确认影响范围。
        </div>
      )}
      <div className="aa-actions">
        <button className="btn" onClick={() => onDecide(false, false)}>
          拒绝
        </button>
        <button className="btn" onClick={() => onDecide(true, false)}>
          允许一次
        </button>
        <button className="btn primary" onClick={() => onDecide(true, true)}>
          始终允许此工具
        </button>
      </div>
    </div>
  );
}
