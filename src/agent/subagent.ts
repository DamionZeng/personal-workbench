import type { AiModelConfig } from "../ai";
import { runLoop } from "./loop";
import { isReadOnlyTool } from "./permissions";
import type { AgentCallbacks, PlanTodo, RunPolicy, ToolSpec } from "./types";

export interface SubagentResult {
  summary: string;
  steps: number;
  toolCalls: number;
}

/**
 * 只读调研子代理：使用独立上下文，主代理只接收最终摘要，
 * 避免大范围搜索结果污染主会话上下文。
 */
export async function runResearchSubagent(opts: {
  model: AiModelConfig;
  signal: AbortSignal;
  tools: ToolSpec[];
  query: string;
  maxSteps?: number;
  maxToolCalls?: number;
  maxWallMs?: number;
}): Promise<SubagentResult | null> {
  const tools = opts.tools.filter((t) => isReadOnlyTool(t));
  const policy: RunPolicy = {
    taskClass: "research",
    mode: "read-only",
    maxSteps: opts.maxSteps ?? 6,
    maxToolCalls: opts.maxToolCalls ?? 6,
    maxWallMs: opts.maxWallMs ?? 60_000,
    parallelReads: true,
    allowShell: false,
    voiceMode: false,
  };

  const system = [
    "你是只读调研子代理，只负责收集资料，不执行写入或系统命令。",
    "要求：",
    "1. 使用提供的只读工具查找与问题最相关的事实。",
    "2. 最多 6 次工具调用；找到足够信息就停止，不要反复搜索。",
    "3. 最终只输出：结论、证据（记录 id 或短引用）、置信度、仍缺失的信息。",
    "4. 不要输出工具调用过程或大段原始数据。",
  ].join("\n");

  const noop: AgentCallbacks = {
    onDelta: () => undefined,
    onMessage: () => undefined,
    onApproval: async () => false,
    onAsk: async () => [],
    onPlan: (_todos: PlanTodo[]) => undefined,
  };

  const result = await runLoop({
    model: opts.model,
    signal: opts.signal,
    policy,
    tools,
    messages: [
      { role: "system", content: system },
      { role: "user", content: opts.query },
    ],
    callbacks: noop,
    emit: () => undefined,
    mode: "subagent",
  });

  if (result.stopReason !== "completed") return null;
  const summary = (result.lastAssistant?.content ?? "").trim();
  if (!summary) return null;
  return { summary, steps: result.steps, toolCalls: result.toolCalls };
}
