import type { StoredMessage } from "./types";

/** 粗略 token 估算：中文约 1 字 ≈ 0.6 token，英文约 4 字符 ≈ 1 token */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x4e00 && code <= 0x9fff) cjk += 1;
  }
  const rest = text.length - cjk;
  return Math.ceil(cjk * 1.05 + rest / 4);
}

export function messagesTokens(messages: StoredMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += estimateTokens(m.content ?? "") + 8;
    if (m.tool_calls?.length) {
      for (const call of m.tool_calls) {
        total += estimateTokens(call.function.name) + estimateTokens(call.function.arguments) + 8;
      }
    }
  }
  return total;
}

export interface ContextBudget {
  maxTokens: number;
  reserveForAnswer: number;
  toolResultBudget: number;
  compactAt: number;
}

export const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  maxTokens: 24_000,
  reserveForAnswer: 4_000,
  toolResultBudget: 4_000,
  compactAt: 18_000,
};

export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（已截断）`;
}

/** 只保留最近若干条，并从用户消息处截断，避免切断工具结果与对应调用 */
export function trimHistory(history: StoredMessage[], max: number): StoredMessage[] {
  if (history.length <= max) return history;
  let start = history.length - max;
  while (start < history.length && history[start].role !== "user") start += 1;
  return history.slice(start);
}

/** 中断或异常可能导致工具调用缺少结果，补一条占位结果，保证请求合法 */
export function normalizeToolMessages(list: StoredMessage[]): StoredMessage[] {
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

function oneLine(text: string, max = 120): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function itemBrief(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === "string") return oneLine(value, 80);
  if (typeof value !== "object") return String(value);
  const obj = value as Record<string, unknown>;
  const pickKeys = ["id", "title", "name", "query", "path", "status", "due_date", "updated_at"];
  const parts: string[] = [];
  for (const k of pickKeys) {
    const v = obj[k];
    if (typeof v === "string" && v) parts.push(`${k}=${oneLine(v, 40)}`);
  }
  if (parts.length) return parts.join(" ");
  try {
    return oneLine(JSON.stringify(obj), 120);
  } catch {
    return "";
  }
}

/** 把大的工具结果压成结构化摘要（表格、列表、日志） */
export function summarizeValue(value: unknown): string {
  if (value === null || value === undefined) return "无返回内容";
  if (typeof value === "string") return oneLine(value, 200);
  if (Array.isArray(value)) {
    const head = value.slice(0, 6).map(itemBrief).filter(Boolean);
    return `共 ${value.length} 项${head.length ? `：${head.join("；")}` : ""}`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.rows)) {
      const table = obj.table as Record<string, unknown> | undefined;
      const columns = Array.isArray(table?.columns)
        ? (table?.columns as Record<string, unknown>[])
            .map((c) => String(c.name ?? c.key ?? ""))
            .filter(Boolean)
        : [];
      const rows = (obj.rows as unknown[]).slice(0, 3).map(itemBrief).filter(Boolean);
      return [
        `表格「${String(table?.title ?? "未命名")}」，共 ${obj.total_rows ?? obj.rows.length} 行`,
        columns.length ? `列：${columns.join(" / ")}` : "",
        rows.length ? `前几行：${rows.join("；")}` : "",
      ]
        .filter(Boolean)
        .join("；");
    }
    const keys = Object.keys(obj);
    const listKey = keys.find((k) => Array.isArray(obj[k]));
    if (listKey) {
      const arr = obj[listKey] as unknown[];
      return `${listKey}：共 ${arr.length} 项${arr.length ? `，${itemBrief(arr[0])}` : ""}`;
    }
    return oneLine(JSON.stringify(obj), 300);
  }
  return String(value);
}

/** 结果超预算时保留结构化摘要与截断预览 */
export function fitToolResult(
  raw: unknown,
  budget: number,
): { content: string; summary: string; truncated: boolean } {
  const summary = summarizeValue(raw);
  let serialized: string;
  try {
    serialized = JSON.stringify(raw ?? null);
  } catch {
    serialized = String(raw);
  }
  if (serialized.length <= budget) {
    return { content: serialized, summary, truncated: false };
  }
  return {
    content: JSON.stringify({
      ok: true,
      summary,
      truncated: true,
      hint: "结果较长已压缩；需要细节时请用更具体的查询参数重新调用。",
    }),
    summary,
    truncated: true,
  };
}

/** 旧会话压缩：保留目标与关键结论，把早期工具结果替换为摘要 */
export function compactHistory(
  history: StoredMessage[],
  budget: ContextBudget,
): StoredMessage[] {
  const total = messagesTokens(history);
  if (total <= budget.compactAt) return trimHistory(history, 40);

  const keep = 8;
  const splitAt = Math.max(0, history.length - keep);
  const older = history.slice(0, splitAt);
  let recent = history.slice(splitAt);
  while (recent.length && recent[0].role !== "user") recent = recent.slice(1);

  const goals: string[] = [];
  const facts: string[] = [];
  for (const m of older) {
    if (m.role === "user") goals.push(oneLine(m.content, 80));
    else if (m.role === "assistant" && !m.tool_calls?.length && m.content.trim()) {
      facts.push(oneLine(m.content, 100));
    } else if (m.role === "tool") {
      const sum = m.meta?.summary;
      if (sum) facts.push(oneLine(sum, 100));
    }
  }

  const summary = [
    "【早前对话摘要（已压缩）】",
    goals.length ? `用户目标：${goals.slice(-6).join("；")}` : "",
    facts.length ? `已确认：${facts.slice(-8).join("；")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const summaryMsg: StoredMessage = { role: "system", content: summary };
  return [summaryMsg, ...recent];
}
