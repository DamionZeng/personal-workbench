import { memo, useState, useSyncExternalStore } from "react";
import { CheckCircle2, ChevronDown, Loader2 } from "lucide-react";
import type { OpenAiToolCall, StoredMessage, ToolStatus } from "../agent/types";
import { streamStore } from "../agent/stream";
import { AgentToolCard } from "./AgentToolCard";

export interface ActivityTool {
  call: OpenAiToolCall;
  result?: StoredMessage;
}

export interface ActivityStep {
  key: string;
  text: string;
  tools: ActivityTool[];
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

export const AgentActivity = memo(function AgentActivity({
  steps,
  running,
  approvalId,
}: {
  steps: ActivityStep[];
  running: boolean;
  approvalId?: string;
}) {
  const [open, setOpen] = useState(false);
  // 只订阅“是否在生成”这个布尔值，避免流式文本把整块步骤重渲染
  const streaming = useSyncExternalStore(streamStore.subscribe, () => streamStore.get().length > 0);
  const toolCount = steps.reduce((n, s) => n + s.tools.length, 0);
  const title = running
    ? streaming
      ? "正在生成回复…"
      : toolCount > 0
        ? `正在执行 · ${toolCount} 个操作`
        : "正在思考…"
    : `已完成 ${steps.length} 步 · ${toolCount} 个操作`;

  return (
    <div className={`agent-activity${running ? " running" : ""}`}>
      <button className="act-head" onClick={() => setOpen((v) => !v)}>
        {running ? (
          <Loader2 size={13} className="tool-spin" />
        ) : (
          <CheckCircle2 size={13} />
        )}
        <span className="act-title">{title}</span>
        <span className="act-hint">{open ? "收起" : "展开"}</span>
        <ChevronDown size={13} className={`act-chev${open ? " up" : ""}`} />
      </button>
      {open && (
        <div className="act-body">
          {steps.map((step, i) => (
            <div key={step.key} className="act-step">
              <div className="act-step-title">第 {i + 1} 步</div>
              {step.text && (
                <div className="act-text">
                  {step.text.length > 8000 ? `${step.text.slice(0, 8000)}…` : step.text}
                </div>
              )}
              {step.tools.map(({ call, result }) => {
                const status: ToolStatus =
                  result?.meta?.status ??
                  (approvalId === call.id ? "pending" : running ? "running" : "pending");
                const args = result?.meta?.args ?? parseArgs(call.function.arguments);
                return (
                  <AgentToolCard
                    key={call.id}
                    name={call.function.name}
                    args={args}
                    status={status}
                    result={result?.content}
                    error={result?.meta?.error}
                  />
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
});
