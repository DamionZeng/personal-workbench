import { memo, useState, useSyncExternalStore } from "react";
import { CheckCircle2, ChevronDown, Loader2 } from "lucide-react";
import type { OpenAiToolCall, PlanTodo, StoredMessage, ToolStatus } from "../agent/types";
import { streamStore } from "../agent/stream";
import { AgentToolCard } from "./AgentToolCard";
import { AgentToolGroup } from "./AgentToolGroup";

export interface ActivityTool {
  call: OpenAiToolCall;
  result?: StoredMessage;
}

export interface ActivityStep {
  key: string;
  text: string;
  tools: ActivityTool[];
}

export interface ActivityBudget {
  steps: number;
  maxSteps: number;
  toolCalls: number;
  maxToolCalls: number;
}

export const AgentActivity = memo(function AgentActivity({
  steps,
  running,
  approvalId,
  taskLabel,
  budget,
  plan,
}: {
  steps: ActivityStep[];
  running: boolean;
  approvalId?: string;
  taskLabel?: string;
  budget?: ActivityBudget;
  plan?: PlanTodo[];
}) {
  const [open, setOpen] = useState(false);
  // 只订阅“是否在生成”这个布尔值，避免流式文本把整块步骤重渲染
  const streaming = useSyncExternalStore(streamStore.subscribe, () => streamStore.get().length > 0);
  const toolCount = steps.reduce((n, s) => n + groupTools(s.tools).length, 0);
  const label = taskLabel ? `${taskLabel} · ` : "";
  const title = running
    ? streaming
      ? `${label}正在生成回复…`
      : toolCount > 0
        ? `${label}正在执行 · ${toolCount} 个操作`
        : `${label}正在思考…`
    : `${label}已完成 · ${toolCount} 个操作`;
  const budgetText =
    budget && budget.maxSteps > 0
      ? `工具 ${budget.toolCalls} 次 · 步数 ${budget.steps}/${budget.maxSteps}`
      : "";

  return (
    <div className={`agent-activity${running ? " running" : ""}`}>
      <button className="act-head" onClick={() => setOpen((v) => !v)}>
        {running ? (
          <Loader2 size={13} className="tool-spin" />
        ) : (
          <CheckCircle2 size={13} />
        )}
        <span className="act-title">{title}</span>
        {budgetText && <span className="act-budget">{budgetText}</span>}
        <span className="act-hint">{open ? "收起" : "展开"}</span>
        <ChevronDown size={13} className={`act-chev${open ? " up" : ""}`} />
      </button>
      {plan && plan.length > 0 && (
        <div className="act-plan">
          {plan.map((todo) => (
            <span key={todo.id} className={`act-plan-item ${todo.status}`}>
              {todo.title}
            </span>
          ))}
        </div>
      )}
      {open && (
        <div className="act-body">
          {steps.map((step, i) => (
            <div key={step.key} className="act-step">
              <div className="act-step-title">第 {i + 1} 轮</div>
              {step.text && (
                <div className="act-text">
                  {step.text.length > 8000 ? `${step.text.slice(0, 8000)}…` : step.text}
                </div>
              )}
              {groupTools(step.tools).map((group) => {
                if (group.items.length > 1) {
                  return (
                    <AgentToolGroup
                      key={group.items[0].call.id}
                      name={group.name}
                      items={group.items}
                      approvalId={approvalId}
                      running={running}
                    />
                  );
                }
                const { call, result } = group.items[0];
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

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/** 把同一轮里连续的同名工具调用合并成一组，批量操作不再刷屏 */
function groupTools(tools: ActivityTool[]): { name: string; items: ActivityTool[] }[] {
  const groups: { name: string; items: ActivityTool[] }[] = [];
  for (const item of tools) {
    const name = item.call.function.name;
    const last = groups[groups.length - 1];
    if (last && last.name === name) last.items.push(item);
    else groups.push({ name, items: [item] });
  }
  return groups;
}
