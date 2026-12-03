import { memo, useMemo, useState } from "react";
import {
  Ban,
  Check,
  ChevronRight,
  CircleAlert,
  Clock,
  Loader2,
  Terminal,
} from "lucide-react";
import type { ToolStatus } from "../agent/types";

const LABELS: Record<string, string> = {
  ask_user: "询问用户",
  plan_tasks: "更新计划",
  find_in_sheets: "查找表格内容",
  file_search: "查找文件",
  get_overview: "工作台概览",
  search_workspace: "全局搜索",
  list_tasks: "查询任务",
  get_task: "查看任务",
  create_task: "新建任务",
  create_tasks: "批量新建任务",
  update_task: "修改任务",
  toggle_task: "切换完成",
  delete_task: "删除任务",
  list_notes: "查询备忘",
  get_note: "查看备忘",
  create_note: "新建备忘",
  update_note: "修改备忘",
  delete_note: "删除备忘",
  list_sheets: "列出表格",
  get_sheet: "读取表格",
  create_sheet: "新建表格",
  append_sheet_rows: "追加表格行",
  list_files: "列出文件",
  add_file_refs: "添加文件引用",
  open_file: "打开文件",
  open_url: "打开链接",
  open_folder: "打开文件夹",
  delete_file: "删除文件索引",
  list_processes: "查看进程",
  open_app: "启动应用",
  focus_window: "聚焦窗口",
  screenshot: "截屏",
  run_shell: "执行命令",
};

const STATUS_TEXT: Record<ToolStatus, string> = {
  pending: "等待中",
  running: "执行中",
  success: "已完成",
  error: "失败",
  denied: "已拒绝",
};

/** 详情最多展示的字符数，避免超大参数拖慢渲染 */
const MAX_ARGS_CHARS = 12_000;
const MAX_RESULT_CHARS = 20_000;

function clipDetail(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（内容较长，已截断显示）`;
}

function prettyJson(value: unknown, max: number): string {
  try {
    return clipDetail(JSON.stringify(value, null, 2) ?? "", max);
  } catch {
    return "";
  }
}

function prettyResult(raw: string): string {
  if (raw.length > MAX_RESULT_CHARS * 4) return clipDetail(raw, MAX_RESULT_CHARS);
  try {
    return clipDetail(JSON.stringify(JSON.parse(raw), null, 2), MAX_RESULT_CHARS);
  } catch {
    return clipDetail(raw, MAX_RESULT_CHARS);
  }
}

export function toolLabel(name: string): string {
  return LABELS[name] ?? name;
}

export const TOOL_STATUS_TEXT: Record<ToolStatus, string> = STATUS_TEXT;

function toolArgsSummary(args: Record<string, unknown>): string {
  const keys = ["title", "question", "query", "q", "pattern", "name", "target", "url", "path", "id", "command", "table_id"];
  for (const k of keys) {
    const v = args?.[k];
    if (typeof v === "string" && v.trim()) {
      const text = v.trim();
      return text.length > 48 ? `${text.slice(0, 48)}…` : text;
    }
  }
  return "";
}

export const argsSummary = toolArgsSummary;

function StatusIcon({ status }: { status: ToolStatus }) {
  if (status === "running") return <Loader2 size={13} className="tool-spin" />;
  if (status === "success") return <Check size={13} />;
  if (status === "error") return <CircleAlert size={13} />;
  if (status === "denied") return <Ban size={13} />;
  return <Clock size={13} />;
}

export const AgentToolCard = memo(function AgentToolCard({
  name,
  args,
  status,
  result,
  error,
}: {
  name: string;
  args: Record<string, unknown>;
  status: ToolStatus;
  result?: string;
  error?: string;
}) {
  const [open, setOpen] = useState(false);
  const label = LABELS[name] ?? name;
  const summary = argsSummary(args);
  const hasArgs = Object.keys(args).length > 0;
  const hasDetail = Boolean(result) || hasArgs;

  // 展开内容只在参数/结果变化时序列化一次，避免执行中反复重算
  const argsText = useMemo(() => (hasArgs ? prettyJson(args, MAX_ARGS_CHARS) : ""), [args, hasArgs]);
  const resultText = useMemo(() => (result ? prettyResult(result) : ""), [result]);

  return (
    <div className={`tool-card ${status}`}>
      <button className="tool-head" onClick={() => setOpen((v) => !v)} disabled={!hasDetail}>
        <span className="tool-ico">
          <Terminal size={13} />
        </span>
        <span className="tool-name">{label}</span>
        {summary && <span className="tool-args">{summary}</span>}
        <span className="tool-status">
          <StatusIcon status={status} />
          {STATUS_TEXT[status]}
        </span>
        {hasDetail && <ChevronRight size={13} className={`tool-chev${open ? " open" : ""}`} />}
      </button>
      {open && (
        <div className="tool-body">
          {argsText && (
            <>
              <div className="tool-label">参数</div>
              <pre className="tool-pre">{argsText}</pre>
            </>
          )}
          {resultText && (
            <>
              <div className="tool-label">结果</div>
              <pre className="tool-pre">{resultText}</pre>
            </>
          )}
          {error && !result && (
            <>
              <div className="tool-label">错误</div>
              <pre className="tool-pre error">{clipDetail(error, MAX_RESULT_CHARS)}</pre>
            </>
          )}
        </div>
      )}
      {status === "error" && !open && error && <div className="tool-error">{error}</div>}
      {status === "denied" && !open && <div className="tool-error">用户拒绝了这次操作</div>}
    </div>
  );
});
