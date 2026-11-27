import type { AiModelConfig } from "../ai";
import { streamChat } from "./llm";
import { TOOLS } from "./tools";
import type { AgentCallbacks, StoredMessage, ToolRun, ToolSpec } from "./types";

const MAX_STEPS = 100;
const MAX_TOOL_CHARS = 4000;
const MAX_SKILL_CHARS = 30000;
const MAX_MCP_CHARS = 12000;

function toolResultLimit(name: string) {
  if (name === "load_skill" || name === "read_skill_file") return MAX_SKILL_CHARS;
  if (name.startsWith("mcp__")) return MAX_MCP_CHARS;
  return MAX_TOOL_CHARS;
}
const MAX_HISTORY = 40;

function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function truncate(text: string, max: number) {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（已截断）`;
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

/** 只保留最近若干条，并从用户消息处截断，避免切断工具结果与对应调用 */
function trimHistory(history: StoredMessage[], max: number): StoredMessage[] {
  if (history.length <= max) return history;
  let start = history.length - max;
  while (start < history.length && history[start].role !== "user") start += 1;
  return history.slice(start);
}

/** 中断或异常可能导致工具调用缺少结果，补一条占位结果，保证请求合法 */
function normalizeToolMessages(list: StoredMessage[]): StoredMessage[] {
  const out: StoredMessage[] = [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    out.push(m);
    if (m.role !== "assistant" || !m.tool_calls?.length) continue;
    const answered = new Set<string>();
    for (let j = i + 1; j < list.length && list[j].role === "tool"; j++) {
      const id = list[j].tool_call_id;
      if (id) answered.add(id);
    }
    for (const call of m.tool_calls) {
      if (answered.has(call.id)) continue;
      out.push({
        role: "tool",
        tool_call_id: call.id,
        name: call.function.name,
        content: JSON.stringify({ ok: false, error: "该操作未执行（会话中断）" }),
        meta: { status: "error", error: "该操作未执行" },
      });
    }
  }
  return out;
}

export function allowKey(name: string) {
  return `workbench.agent.allow.${name}`;
}

export function isToolAlwaysAllowed(name: string) {
  try {
    return localStorage.getItem(allowKey(name)) === "1";
  } catch {
    return false;
  }
}

export function setToolAlwaysAllowed(name: string) {
  try {
    localStorage.setItem(allowKey(name), "1");
  } catch {
    /* ignore */
  }
}

export async function runAgent(opts: {
  systemPrompt: string;
  history: StoredMessage[];
  text: string;
  model: AiModelConfig;
  signal: AbortSignal;
  callbacks: AgentCallbacks;
  tools?: ToolSpec[];
  /** 附加到本轮用户消息上的元信息（如回退快照 id） */
  turnMeta?: StoredMessage["meta"];
}): Promise<void> {
  const extraTools = opts.tools ?? [];
  const tools = extraTools.length ? [...TOOLS, ...extraTools] : TOOLS;
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const userMessage: StoredMessage = {
    id: uid("u"),
    role: "user",
    content: opts.text,
    createdAt: nowIso(),
    meta: opts.turnMeta,
  };
  const messages: StoredMessage[] = [
    { role: "system", content: opts.systemPrompt },
    ...trimHistory(opts.history, MAX_HISTORY),
    userMessage,
  ];
  opts.callbacks.onMessage(userMessage);

  for (let step = 0; step < MAX_STEPS; step++) {
    if (opts.signal.aborted) {
      throw new DOMException("已停止", "AbortError");
    }

    const result = await streamChat({
      model: opts.model,
      messages: normalizeToolMessages(messages),
      tools,
      signal: opts.signal,
      onDelta: opts.callbacks.onDelta,
    });

    const assistant: StoredMessage = {
      id: uid("a"),
      role: "assistant",
      content: result.content,
      tool_calls: result.toolCalls.length ? result.toolCalls : undefined,
      createdAt: nowIso(),
    };
    messages.push(assistant);
    opts.callbacks.onMessage(assistant);

    if (result.toolCalls.length === 0) return;

    for (const call of result.toolCalls) {
      if (opts.signal.aborted) {
        throw new DOMException("已停止", "AbortError");
      }
      const tool = toolMap.get(call.function.name);
      const args = parseArgs(call.function.arguments);
      const startedAt = Date.now();
      const run: ToolRun = {
        id: call.id,
        name: call.function.name,
        args,
        status: "pending",
        startedAt,
      };

      let content: string;
      let status: "success" | "error" | "denied" = "success";
      let errorText: string | undefined;

      if (!tool) {
        status = "error";
        errorText = `未知工具：${call.function.name}`;
        content = JSON.stringify({ ok: false, error: errorText });
      } else {
        const needApproval = tool.risk === "dangerous" && !isToolAlwaysAllowed(tool.name);
        const allowed = needApproval ? await opts.callbacks.onApproval(run) : true;
        if (!allowed || opts.signal.aborted) {
          status = "denied";
          errorText = "用户拒绝执行";
          content = JSON.stringify({ ok: false, error: errorText });
        } else {
          try {
            const value = await tool.run(args);
            content = truncate(JSON.stringify(value ?? null), toolResultLimit(tool.name));
          } catch (e) {
            status = "error";
            errorText = e instanceof Error ? e.message : String(e);
            content = truncate(
              JSON.stringify({ ok: false, error: errorText }),
              toolResultLimit(tool.name),
            );
          }
        }
      }

      const toolMessage: StoredMessage = {
        id: uid("t"),
        role: "tool",
        tool_call_id: call.id,
        name: call.function.name,
        content,
        createdAt: nowIso(),
        meta: {
          status,
          args,
          startedAt,
          endedAt: Date.now(),
          error: errorText,
        },
      };
      messages.push(toolMessage);
      opts.callbacks.onMessage(toolMessage);
    }
  }

  throw new Error("执行步数过多（100 步）已停止，请把任务拆小一些再试。");
}
