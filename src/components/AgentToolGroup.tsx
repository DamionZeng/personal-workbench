import { useState } from "react";
import { CheckCircle2, ChevronRight, CircleAlert, Loader2, Layers } from "lucide-react";
import type { OpenAiToolCall, StoredMessage, ToolStatus } from "../agent/types";
import { AgentToolCard, argsSummary, toolLabel } from "./AgentToolCard";

export interface AgentToolItem {
  call: OpenAiToolCall;
  result?: StoredMessage;
}

function statusOf(item: AgentToolItem, approvalId?: string, running?: boolean): ToolStatus {
  return (
    item.result?.meta?.status ??
    (approvalId === item.call.id ? "pending" : running ? "running" : "pending")
  );
}

/**
 * 批量工具调用折叠成一张卡片：21 条任务创建显示为一组，而不是 21 张卡。
 */
export function AgentToolGroup({
  name,
  items,
  approvalId,
  running,
}: {
  name: string;
  items: AgentToolItem[];
  approvalId?: string;
  running?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const total = items.length;
  const statuses = items.map((item) => statusOf(item, approvalId, running));
  const done = statuses.filter((s) => s === "success").length;
  const failed = statuses.filter((s) => s === "error" || s === "denied").length;
  const active = statuses.filter((s) => s === "running" || s === "pending").length;

  const first = items[0] ? argsSummary(items[0].result?.meta?.args ?? parseArgs(items[0].call.function.arguments)) : "";
  const lastItem = items[total - 1];
  const last = lastItem
    ? argsSummary(lastItem.result?.meta?.args ?? parseArgs(lastItem.call.function.arguments))
    : "";
  const preview = first && last && first !== last ? `${first} … ${last}` : first;

  const statusText = active
    ? running
      ? `执行中 ${done}/${total}`
      : `已完成 ${done}/${total} · 未执行 ${active}`
    : failed
      ? `完成 ${done} · 失败 ${failed}`
      : `已完成 ${total}`;

  return (
    <div className={`tool-group ${active && running ? "running" : failed ? "error" : "success"}`}>
      <button className="tool-group-head" onClick={() => setOpen((v) => !v)}>
        <span className="tool-ico">
          <Layers size={13} />
        </span>
        <span className="tool-group-title">{toolLabel(name)}</span>
        <span className="tool-group-count">×{total}</span>
        {preview && <span className="tool-group-preview">{preview}</span>}
        <span className="tool-status">
          {active && running ? (
            <Loader2 size={13} className="tool-spin" />
          ) : failed ? (
            <CircleAlert size={13} />
          ) : (
            <CheckCircle2 size={13} />
          )}
          {statusText}
        </span>
        <ChevronRight size={13} className={`tool-chev${open ? " open" : ""}`} />
      </button>
      {open && (
        <div className="tool-group-body">
          {items.map((item) => {
            const status = statusOf(item, approvalId, running);
            return (
              <AgentToolCard
                key={item.call.id}
                name={item.call.function.name}
                args={item.result?.meta?.args ?? parseArgs(item.call.function.arguments)}
                status={status}
                result={item.result?.content}
                error={item.result?.meta?.error}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}
