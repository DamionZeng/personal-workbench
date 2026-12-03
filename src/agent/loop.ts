import type { AiModelConfig } from "../ai";
import { streamChat } from "./llm";
import { messagesTokens, normalizeToolMessages, fitToolResult, summarizeValue } from "./context";
import {
  callSignature,
  runPostHooks,
  runPreHooks,
  type PreHookContext,
} from "./hooks";
import { evaluatePermission, isParallelSafe, isReadOnlyTool } from "./permissions";
import type { Emit } from "./events";
import type {
  AgentCallbacks,
  AskRequest,
  OpenAiToolCall,
  PlanTodo,
  RunPolicy,
  StoredMessage,
  StopReason,
  TokenUsage,
  ToolOutcome,
  ToolSpec,
  ToolStatus,
} from "./types";

export interface LoopOptions {
  model: AiModelConfig;
  signal: AbortSignal;
  policy: RunPolicy;
  tools: ToolSpec[];
  messages: StoredMessage[];
  callbacks: AgentCallbacks;
  emit: Emit;
  mode?: "main" | "subagent";
}

export interface LoopResult {
  answer: string;
  steps: number;
  toolCalls: number;
  usage?: TokenUsage;
  stopReason: StopReason;
  messages: StoredMessage[];
  lastAssistant?: StoredMessage;
  deniedAny: boolean;
}

function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function toOutcome(value: unknown): ToolOutcome {
  if (
    value &&
    typeof value === "object" &&
    "ok" in (value as Record<string, unknown>) &&
    "summary" in (value as Record<string, unknown>)
  ) {
    return value as ToolOutcome;
  }
  return { ok: true, summary: summarizeValue(value), data: value };
}

interface CallSlot {
  call: OpenAiToolCall;
  tool?: ToolSpec;
  args: Record<string, unknown>;
  startedAt: number;
  signature: string;
  repeatCount: number;
}

export async function runLoop(opts: LoopOptions): Promise<LoopResult> {
  const { model, signal, policy, callbacks, emit } = opts;
  const messages = normalizeToolMessages(opts.messages);
  const toolMap = new Map(opts.tools.map((t) => [t.name, t]));
  let activeTools = opts.tools;
  const seen = new Map<string, { count: number; outcome?: ToolOutcome }>();
  const startedAt = Date.now();

  let steps = 0;
  let toolCalls = 0;
  let usage: TokenUsage | undefined;
  let stopReason: StopReason = "completed";
  let lastAssistant: StoredMessage | undefined;
  let deniedAny = false;
  let dynamicAllowed: Set<string> | undefined;
  let stepLimit = policy.maxSteps;
  let loopStalled = 0;
  let tokenTotal = 0;
  let finishedNaturally = false;
  /** 单轮工具调用硬上限：防止模型一次返回过多调用 */
  const MAX_CALLS_PER_ROUND = 60;
  /** 工具预算用尽后，再给模型一次“只总结、不调用工具”的机会 */
  let needsSummary = false;

  const ask = async (request: AskRequest): Promise<string[]> => {
    emit({ type: "ask_required", request });
    if (!callbacks.onAsk) return [];
    return callbacks.onAsk(request);
  };

  const plan = (todos: PlanTodo[]) => {
    emit({ type: "plan_updated", todos });
    callbacks.onPlan?.(todos);
  };

  const buildToolMessage = (
    slot: CallSlot,
    status: ToolStatus,
    content: string,
    meta: StoredMessage["meta"],
  ): StoredMessage => ({
    id: uid("t"),
    role: "tool",
    tool_call_id: slot.call.id,
    name: slot.call.function.name,
    content,
    createdAt: nowIso(),
    meta: { ...meta, status, args: slot.args, startedAt: slot.startedAt, endedAt: Date.now() },
  });

  /** 执行单个工具调用，返回工具消息（并行批处理时按原顺序汇总） */
  const executeCall = async (slot: CallSlot): Promise<StoredMessage> => {
    const name = slot.call.function.name;
    const tool = slot.tool;
    if (!tool) {
      return buildToolMessage(
        slot,
        "error",
        JSON.stringify({ ok: false, error: `未知工具：${name}` }),
        { error: `未知工具：${name}` },
      );
    }

    const preCtx: PreHookContext = {
      tool,
      args: slot.args,
      policy,
      signature: slot.signature,
      repeatCount: slot.repeatCount,
      previous: seen.get(slot.signature)?.outcome,
    };
    const hookResult = runPreHooks(preCtx);
    if (hookResult.action === "deny") {
      const reason = hookResult.reason ?? "操作被安全策略拒绝";
      return buildToolMessage(
        slot,
        "denied",
        JSON.stringify({ ok: false, error: reason }),
        { error: reason, reason },
      );
    }
    if (hookResult.outcome) {
      const outcome = hookResult.outcome;
      return buildToolMessage(
        slot,
        outcome.ok ? "success" : "error",
        JSON.stringify({ ok: outcome.ok, summary: outcome.summary, data: outcome.data }),
        { summary: outcome.summary, error: outcome.error },
      );
    }

    const permission = evaluatePermission(tool, slot.args, policy, dynamicAllowed);
    if (permission.action === "deny") {
      const reason = permission.reason ?? "当前策略不允许该操作";
      return buildToolMessage(
        slot,
        "denied",
        JSON.stringify({ ok: false, error: reason }),
        { error: reason, reason },
      );
    }

    const needAsk = permission.action === "ask" || hookResult.action === "ask";
    if (needAsk) {
      const run = {
        id: slot.call.id,
        name,
        args: slot.args,
        status: "pending" as ToolStatus,
        startedAt: slot.startedAt,
        risk: tool.risk,
        reason: permission.reason ?? hookResult.reason,
      };
      emit({ type: "approval_required", run });
      const allowed = await callbacks.onApproval(run);
      if (!allowed) {
        deniedAny = true;
        return buildToolMessage(
          slot,
          "denied",
          JSON.stringify({ ok: false, error: "用户拒绝执行" }),
          { error: "用户拒绝执行", reason: run.reason },
        );
      }
    }

    emit({ type: "tool_started", call: slot.call, risk: tool.risk, reason: permission.reason });

    let outcome: ToolOutcome;
    try {
      const value = await tool.run(slot.args, {
        signal,
        ask,
        plan,
        voiceMode: policy.voiceMode,
      });
      outcome = toOutcome(value);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      outcome = { ok: false, summary: error, error };
    }
    outcome = runPostHooks({ tool, args: slot.args, outcome });

    // 技能声明的工具范围与步数上限可以进一步收窄本轮策略
    if (name === "load_skill" && outcome.ok) {
      const data = outcome.data as
        | { allowed_tools?: string[]; max_steps?: number }
        | undefined;
      if (data?.allowed_tools?.length) {
        dynamicAllowed = new Set([
          ...data.allowed_tools,
          "load_skill",
          "read_skill_file",
        ]);
        activeTools = opts.tools.filter(
          (t) =>
            dynamicAllowed?.has(t.name) ||
            t.name === "ask_user" ||
            t.name === "plan_tasks",
        );
      }
      if (typeof data?.max_steps === "number" && data.max_steps > 0) {
        stepLimit = Math.min(stepLimit, steps + data.max_steps);
      }
    }

    const budget = tool.resultBudget ?? (name.startsWith("mcp__") ? 12_000 : 4_000);
    const fitted = fitToolResult(outcome.data, budget);
    const content = JSON.stringify({
      ok: outcome.ok,
      summary: outcome.summary,
      ...(fitted.content ? { data: safeParse(fitted.content) } : {}),
      ...(fitted.truncated ? { truncated: true } : {}),
      ...(outcome.error ? { error: outcome.error } : {}),
    });

    seen.set(slot.signature, {
      count: (seen.get(slot.signature)?.count ?? 0) + 1,
      outcome,
    });

    return buildToolMessage(slot, outcome.ok ? "success" : "error", content, {
      summary: fitted.summary || outcome.summary,
      error: outcome.error,
      reason: permission.reason,
    });
  };

  const makeSlot = (call: OpenAiToolCall): CallSlot => {
    const args = parseArgs(call.function.arguments);
    const signature = callSignature(call.function.name, args);
    const repeatCount = seen.get(signature)?.count ?? 0;
    return {
      call,
      tool: toolMap.get(call.function.name),
      args,
      startedAt: Date.now(),
      signature,
      repeatCount,
    };
  };

  while (steps < stepLimit) {
    if (signal.aborted) throw new DOMException("已停止", "AbortError");
    if (Date.now() - startedAt > policy.maxWallMs) {
      stopReason = "budget_exhausted";
      break;
    }
    if (policy.maxTokens && tokenTotal > policy.maxTokens) {
      stopReason = "budget_exhausted";
      break;
    }

    const result = await streamChat({
      model,
      messages: normalizeToolMessages(messages),
      tools: activeTools,
      signal,
      onDelta: (text) => {
        emit({ type: "assistant_delta", text });
        callbacks.onDelta(text);
      },
      parallelToolCalls: policy.parallelReads,
    });
    if (result.usage) {
      usage = result.usage;
      tokenTotal += result.usage.totalTokens;
    }

    steps += 1;
    const assistant: StoredMessage = {
      id: uid("a"),
      role: "assistant",
      content: result.content,
      tool_calls: result.toolCalls.length ? result.toolCalls : undefined,
      createdAt: nowIso(),
    };
    messages.push(assistant);
    lastAssistant = assistant;
    callbacks.onMessage(assistant);
    emit({ type: "assistant_message", message: assistant });

    if (result.toolCalls.length === 0) {
      stopReason = "completed";
      finishedNaturally = true;
      break;
    }

    // 批量写入（如一次创建 21 条任务）整轮完整执行，避免被预算截断成
    // “部分成功、部分等待中”；只读调用仍按剩余预算严格限制。
    const bulkWriteRound = result.toolCalls.every((call) => {
      const tool = toolMap.get(call.function.name);
      return !!tool && !isReadOnlyTool(tool);
    });
    const remaining = policy.maxToolCalls - toolCalls;
    let calls: typeof result.toolCalls;
    let truncatedCalls = false;
    if (bulkWriteRound) {
      calls = result.toolCalls.slice(0, MAX_CALLS_PER_ROUND);
      truncatedCalls = result.toolCalls.length > calls.length;
    } else {
      if (remaining <= 0) {
        needsSummary = true;
        break;
      }
      calls = result.toolCalls.slice(0, remaining);
      truncatedCalls = result.toolCalls.length > calls.length;
    }

    const parallelBatch: CallSlot[] = [];
    const flushParallel = async () => {
      if (!parallelBatch.length) return;
      const batch = parallelBatch.splice(0, parallelBatch.length);
      const results = await Promise.all(batch.map((slot) => executeCall(slot)));
      for (const message of results) {
        messages.push(message);
        callbacks.onMessage(message);
        emit({ type: "tool_finished", call: messageToCall(message), result: message });
        toolCalls += 1;
      }
    };

    for (const call of calls) {
      const slot = makeSlot(call);
      const canParallel =
        !!slot.tool &&
        policy.parallelReads &&
        isReadOnlyTool(slot.tool) &&
        isParallelSafe(slot.tool) &&
        !slot.tool.name.startsWith("ask_user") &&
        evaluatePermission(slot.tool, slot.args, policy, dynamicAllowed).action === "allow" &&
        !seen.get(slot.signature)?.outcome;
      if (canParallel) {
        parallelBatch.push(slot);
        continue;
      }
      await flushParallel();
      const message = await executeCall(slot);
      messages.push(message);
      callbacks.onMessage(message);
      emit({ type: "tool_finished", call: messageToCall(message), result: message });
      toolCalls += 1;
      if (slot.repeatCount >= 2) loopStalled += 1;
    }
    await flushParallel();

    if (truncatedCalls) {
      stopReason = "budget_exhausted";
      break;
    }
    if (toolCalls >= policy.maxToolCalls) {
      needsSummary = true;
      break;
    }
    if (loopStalled >= 2) {
      stopReason = "loop_detected";
      break;
    }
  }

  // 批量操作可能一轮就用完工具预算；此时补一次无工具的总结调用，
  // 让模型基于已完成的结果给出最终答复，而不是输出“未完成”。
  if (needsSummary && !signal.aborted) {
    stopReason = "budget_exhausted";
    try {
      const summary = await streamChat({
        model,
        messages: normalizeToolMessages([
          ...messages,
          {
            role: "system",
            content:
              "本轮工具调用预算已用完。请直接根据已有结果给用户最终答复，不要请求任何工具，也不要声称还有未执行的操作。",
          },
        ]),
        tools: [],
        signal,
        onDelta: (text) => {
          emit({ type: "assistant_delta", text });
          callbacks.onDelta(text);
        },
        toolChoice: "none",
      });
      if (summary.usage) {
        usage = summary.usage;
        tokenTotal += summary.usage.totalTokens;
      }
      steps += 1;
      const message: StoredMessage = {
        id: uid("a"),
        role: "assistant",
        content: summary.content,
        createdAt: nowIso(),
      };
      messages.push(message);
      lastAssistant = message;
      callbacks.onMessage(message);
      emit({ type: "assistant_message", message });
      if (summary.content.trim()) {
        stopReason = "completed";
        finishedNaturally = true;
      }
    } catch (e) {
      if (signal.aborted) throw e;
      stopReason = "budget_exhausted";
    }
  }

  if (!finishedNaturally && steps >= stepLimit) {
    // 模型还在尝试调用工具但步数耗尽
    stopReason = "budget_exhausted";
  }

  return {
    answer: lastAssistant?.content ?? "",
    steps,
    toolCalls,
    usage,
    stopReason,
    messages,
    lastAssistant,
    deniedAny,
  };
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** 从工具消息还原调用信息，用于事件流 */
function messageToCall(message: StoredMessage): OpenAiToolCall {
  return {
    id: message.tool_call_id ?? message.id ?? "",
    type: "function",
    function: {
      name: message.name ?? "",
      arguments: JSON.stringify(message.meta?.args ?? {}),
    },
  };
}

export function contextTokens(messages: StoredMessage[]) {
  return messagesTokens(messages);
}
