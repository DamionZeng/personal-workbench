import { api } from "../api";
import type { AiModelConfig } from "../ai";
import type { ChatResult, OpenAiToolCall, StoredMessage } from "./types";
import type { ToolSpec, TokenUsage } from "./types";

interface UsageRaw {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  total_tokens?: unknown;
}

function parseUsage(raw: unknown): TokenUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as UsageRaw;
  const prompt = typeof u.prompt_tokens === "number" ? u.prompt_tokens : 0;
  const completion = typeof u.completion_tokens === "number" ? u.completion_tokens : 0;
  const total = typeof u.total_tokens === "number" ? u.total_tokens : prompt + completion;
  if (!total) return undefined;
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

function toApiMessages(messages: StoredMessage[]) {
  return messages.map((m) => {
    const base: Record<string, unknown> = { role: m.role, content: m.content ?? "" };
    if (m.role === "assistant" && m.tool_calls?.length) base.tool_calls = m.tool_calls;
    if (m.role === "tool") {
      base.tool_call_id = m.tool_call_id;
      if (m.name) base.name = m.name;
    }
    return base;
  });
}

interface RawToolCall {
  id?: unknown;
  function?: { name?: unknown; arguments?: unknown };
}

/** 兼容 OpenAI 返回的各种 tool_calls 形态 */
function normalizeCalls(raw: unknown): OpenAiToolCall[] {
  const list = Array.isArray(raw) ? (raw as RawToolCall[]) : [];
  return list.map((c, i) => ({
    id: typeof c?.id === "string" && c.id ? c.id : `call_${Date.now()}_${i}`,
    type: "function",
    function: {
      name: String(c?.function?.name ?? ""),
      arguments:
        typeof c?.function?.arguments === "string"
          ? c.function.arguments
          : JSON.stringify(c?.function?.arguments ?? {}),
    },
  }));
}

interface CompletionChoice {
  message?: { content?: unknown; tool_calls?: unknown };
  finish_reason?: string;
}

interface CompletionData {
  choices?: CompletionChoice[];
  usage?: unknown;
}

function parseCompletion(data: CompletionData): ChatResult {
  const message = data?.choices?.[0]?.message ?? {};
  return {
    content: typeof message.content === "string" ? message.content : "",
    toolCalls: normalizeCalls(message.tool_calls),
    finishReason: data?.choices?.[0]?.finish_reason,
    usage: parseUsage(data?.usage),
  };
}

async function proxyCompletion(
  url: string,
  key: string,
  payload: string,
  signal: AbortSignal,
  onDelta: (text: string) => void,
): Promise<ChatResult> {
  const res = await api.llmChat(url, key, payload);
  if (signal.aborted) throw new DOMException("已停止", "AbortError");
  if (!res.ok) {
    const hint =
      res.status === 400 || res.status === 404
        ? "（可能是当前模型不支持工具调用，请在 AI 服务中更换模型）"
        : "";
    throw new Error(
      `请求失败（${res.status}）${hint}${res.body ? `：${res.body.slice(0, 200)}` : ""}`,
    );
  }
  let data: CompletionData;
  try {
    data = JSON.parse(res.body) as CompletionData;
  } catch {
    throw new Error("接口返回了无法解析的内容，请检查接口地址是否为 OpenAI 兼容格式");
  }
  const result = parseCompletion(data);
  if (result.content) onDelta(result.content);
  return result;
}

interface StreamToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

interface StreamChoice {
  finish_reason?: string;
  delta?: { content?: unknown; tool_calls?: StreamToolCallDelta[] };
}

interface StreamEvent {
  choices?: StreamChoice[];
  usage?: unknown;
}

export interface StreamChatOptions {
  model: AiModelConfig;
  messages: StoredMessage[];
  tools: ToolSpec[];
  signal: AbortSignal;
  onDelta: (text: string) => void;
  /** 输出上限，用于分类等短调用 */
  maxTokens?: number;
  temperature?: number;
  /** 模型支持时允许一次返回多个工具调用 */
  parallelToolCalls?: boolean;
  /** 无工具可用的场景可设为 "none" */
  toolChoice?: "auto" | "none";
}

export async function streamChat(opts: StreamChatOptions): Promise<ChatResult> {
  const base = (opts.model.base ?? "").replace(/\/+$/, "");
  const url = `${base}/chat/completions`;
  const key = opts.model.key.trim();
  const request: Record<string, unknown> = {
    model: opts.model.model,
    messages: toApiMessages(opts.messages),
  };
  if (opts.tools.length > 0) {
    request.tools = opts.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    request.tool_choice = opts.toolChoice ?? "auto";
  }
  if (typeof opts.maxTokens === "number") request.max_tokens = opts.maxTokens;
  if (typeof opts.temperature === "number") request.temperature = opts.temperature;
  if (opts.parallelToolCalls !== undefined && opts.tools.length > 0) {
    request.parallel_tool_calls = opts.parallelToolCalls;
  }
  const payload = JSON.stringify({
    ...request,
    stream: true,
    stream_options: { include_usage: true },
  });
  const payloadPlain = JSON.stringify({ ...request, stream: false });

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      signal: opts.signal,
      body: payload,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    // 本地服务或未开启 CORS 时，浏览器直连会失败，改用系统 curl 代理
    return proxyCompletion(url, key, payloadPlain, opts.signal, opts.onDelta);
  }

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    const hint =
      res.status === 400 || res.status === 404
        ? "（可能是当前模型不支持工具调用，请在 AI 服务中更换模型）"
        : "";
    throw new Error(`请求失败（${res.status}）${hint}${detail ? `：${detail.slice(0, 200)}` : ""}`);
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream") || !res.body) {
    const data = (await res.json()) as CompletionData;
    return parseCompletion(data);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let finishReason: string | undefined;
  let usage: TokenUsage | undefined;
  const calls: { id?: string; name?: string; args: string }[] = [];

  const handleEvent = (payload: string) => {
    const data = payload.trim();
    if (!data || data === "[DONE]") return;
    let json: StreamEvent;
    try {
      json = JSON.parse(data) as StreamEvent;
    } catch {
      return;
    }
    const parsedUsage = parseUsage(json?.usage);
    if (parsedUsage) usage = parsedUsage;
    const choice = json?.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta ?? {};
    if (typeof delta.content === "string" && delta.content) {
      content += delta.content;
      opts.onDelta(delta.content);
    }
    const tcs = delta.tool_calls;
    if (Array.isArray(tcs)) {
      for (const tc of tcs) {
        const idx = typeof tc.index === "number" ? tc.index : calls.length;
        while (calls.length <= idx) calls.push({ args: "" });
        const slot = calls[idx];
        if (typeof tc.id === "string" && tc.id) slot.id = tc.id;
        if (typeof tc.function?.name === "string" && tc.function.name) {
          slot.name = tc.function.name;
        }
        if (typeof tc.function?.arguments === "string") {
          slot.args += tc.function.arguments;
        }
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const lines = part.split(/\r?\n/);
      const dataLines = lines
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim());
      if (dataLines.length) handleEvent(dataLines.join("\n"));
    }
  }
  if (buffer.trim()) {
    const dataLines = buffer
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim());
    if (dataLines.length) handleEvent(dataLines.join("\n"));
  }

  const toolCalls: OpenAiToolCall[] = calls
    .filter((c) => c.name)
    .map((c, i) => ({
      id: c.id || `call_${Date.now()}_${i}`,
      type: "function",
      function: { name: c.name as string, arguments: c.args || "{}" },
    }));

  return { content, toolCalls, finishReason, usage };
}
