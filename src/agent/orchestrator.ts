import type { AiModelConfig } from "../ai";
import { compactHistory, DEFAULT_CONTEXT_BUDGET } from "./context";
import { createEmitter } from "./events";
import { runLoop, type LoopResult } from "./loop";
import { describePolicy, policyForTask, policyLabel, selectToolsForPolicy } from "./policy";
import { routeTask } from "./router";
import { runResearchSubagent } from "./subagent";
import { newRunId, traceStore } from "./trace";
import type {
  AgentCallbacks,
  RunPolicy,
  StoredMessage,
  TaskClass,
  ToolSpec,
} from "./types";

export interface OrchestratorOptions {
  systemPrompt: string;
  history: StoredMessage[];
  text: string;
  model: AiModelConfig;
  signal: AbortSignal;
  callbacks: AgentCallbacks;
  tools?: ToolSpec[];
  turnMeta?: StoredMessage["meta"];
  policy?: RunPolicy;
  taskClass?: TaskClass;
  voiceMode?: boolean;
  sessionId?: string;
  /** 关闭模型分类，只走确定性规则（评测时使用） */
  modelRouting?: boolean;
}

function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function composeStopAnswer(result: LoopResult, policy: RunPolicy): string {
  const okTools = result.messages
    .filter((m) => m.role === "tool" && m.meta?.status === "success")
    .slice(-3)
    .map((m) => m.meta?.summary ?? m.name ?? "")
    .filter(Boolean);
  const missing =
    result.stopReason === "loop_detected"
      ? "检测到重复调用，已停止继续尝试"
      : result.stopReason === "approval_denied"
        ? "有操作未获得确认"
        : "已达到本轮的步数或时间上限";
  const body = [
    `【未完成】${missing}（${policyLabel(policy.taskClass)}，已执行 ${result.steps} 步 / ${result.toolCalls} 次工具调用）。`,
    okTools.length ? `已找到：${okTools.join("；")}` : "已找到：暂无明确结果。",
    "是否继续？可以缩小范围、换一个关键词，或告诉我更具体的目标。",
  ].join("\n");
  if (!policy.voiceMode) return body;
  return `【播报】找到部分结果，需要你确认下一步\n${body}`;
}

export async function orchestrate(opts: OrchestratorOptions): Promise<void> {
  const runId = newRunId();
  const voiceMode = !!opts.voiceMode;
  const emit = createEmitter(opts.callbacks, voiceMode);

  let policy = opts.policy;
  if (!policy) {
    const route =
      opts.taskClass !== undefined
        ? { taskClass: opts.taskClass }
        : await routeTask({
            text: opts.text,
            model: opts.model,
            signal: opts.signal,
            modelFallback: opts.modelRouting !== false && !voiceMode,
          });
    policy = policyForTask(route.taskClass, voiceMode);
  } else if (voiceMode) {
    policy = { ...policy, voiceMode: true };
  }

  emit({ type: "run_started", runId, taskClass: policy.taskClass, policy });

  const startedAt = Date.now();
  const userMessage: StoredMessage = {
    id: uid("u"),
    role: "user",
    content: opts.text,
    createdAt: nowIso(),
    meta: opts.turnMeta,
  };
  opts.callbacks.onMessage(userMessage);

  const history = compactHistory(opts.history, DEFAULT_CONTEXT_BUDGET);
  const messages: StoredMessage[] = [
    {
      role: "system",
      content: `${opts.systemPrompt}\n\n本轮运行策略：\n${describePolicy(policy)}`,
    },
    ...history,
  ];

  let result: LoopResult;
  try {
    if (policy.taskClass === "research" && !voiceMode) {
      try {
        const brief = await runResearchSubagent({
          model: opts.model,
          signal: opts.signal,
          tools: opts.tools ?? [],
          query: opts.text,
        });
        if (brief?.summary) {
          messages.push({
            role: "system",
            content: [
              "【调研子代理摘要】",
              brief.summary,
              `（子代理执行 ${brief.steps} 步 / ${brief.toolCalls} 次工具调用）`,
            ].join("\n"),
          });
        }
      } catch {
        /* 子代理失败时主流程继续 */
      }
    }

    messages.push(userMessage);

    result = await runLoop({
      model: opts.model,
      signal: opts.signal,
      policy,
      tools: selectToolsForPolicy(opts.tools ?? [], policy),
      messages,
      callbacks: opts.callbacks,
      emit,
      mode: "main",
    });
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === "AbortError";
    if (aborted) {
      emit({ type: "run_aborted" });
      traceStore.record({
        runId,
        sessionId: opts.sessionId,
        taskClass: policy.taskClass,
        policy,
        startedAt,
        endedAt: Date.now(),
        steps: 0,
        toolCalls: 0,
        stopReason: "user_aborted",
        tools: [],
        answerChars: 0,
      });
    } else {
      const message = e instanceof Error ? e.message : String(e);
      emit({ type: "run_failed", error: message });
      traceStore.record({
        runId,
        sessionId: opts.sessionId,
        taskClass: policy.taskClass,
        policy,
        startedAt,
        endedAt: Date.now(),
        steps: 0,
        toolCalls: 0,
        stopReason: "error",
        tools: [],
        answerChars: 0,
      });
    }
    throw e;
  }

  let answer = result.answer.trim();
  let stopReason = result.stopReason;
  if (stopReason !== "completed") {
    const partial = answer;
    answer = composeStopAnswer(result, policy);
    if (partial) {
      answer = `${answer}\n\n已生成的部分说明：${partial}`;
    }
    const finalMessage: StoredMessage = {
      id: uid("a"),
      role: "assistant",
      content: answer,
      createdAt: nowIso(),
      meta: { stopReason },
    };
    opts.callbacks.onMessage(finalMessage);
    emit({ type: "assistant_message", message: finalMessage });
  } else if (result.deniedAny) {
    stopReason = "approval_denied";
  }

  emit({
    type: "run_finished",
    answer,
    steps: result.steps,
    toolCalls: result.toolCalls,
    usage: result.usage,
    stopReason,
    taskClass: policy.taskClass,
  });

  traceStore.record({
    runId,
    sessionId: opts.sessionId,
    taskClass: policy.taskClass,
    policy,
    startedAt,
    endedAt: Date.now(),
    steps: result.steps,
    toolCalls: result.toolCalls,
    usage: result.usage,
    stopReason,
    tools: result.messages
      .filter((m) => m.role === "tool")
      .map((m) => ({
        name: m.name ?? "",
        args: m.meta?.args ?? {},
        status: m.meta?.status ?? "success",
        startedAt: m.meta?.startedAt ?? 0,
        endedAt: m.meta?.endedAt ?? 0,
        ms: Math.max(0, (m.meta?.endedAt ?? 0) - (m.meta?.startedAt ?? 0)),
        reason: m.meta?.reason,
      })),
    answerChars: answer.length,
  });
}
