import type { StoredMessage } from "../../agent/types";
import type { ActivityStep } from "../../components/AgentActivity";

export interface Turn {
  key: string;
  user: StoredMessage;
  steps: ActivityStep[];
  final?: StoredMessage;
}

/** 一轮对话 = 用户消息 + 若干步骤（一次模型响应中的一组工具调用算一步）+ 最终回答 */
export function buildTurns(messages: StoredMessage[]): Turn[] {
  const turns: Turn[] = [];
  let current: Turn | null = null;
  for (const m of messages) {
    if (m.role === "user") {
      current = { key: m.id ?? `turn_${turns.length}`, user: m, steps: [] };
      turns.push(current);
      continue;
    }
    if (m.role === "system" || !current) continue;
    if (m.role === "assistant") {
      if (m.tool_calls?.length) {
        current.steps.push({
          key: m.id ?? `step_${current.steps.length}`,
          text: m.content,
          tools: m.tool_calls.map((call) => ({ call })),
        });
      } else {
        current.final = m;
      }
    } else if (m.role === "tool") {
      for (let i = current.steps.length - 1; i >= 0; i--) {
        const slot = current.steps[i].tools.find((t) => t.call.id === m.tool_call_id);
        if (slot) {
          slot.result = m;
          break;
        }
      }
    }
  }
  return turns;
}

/** 按最近更新日期给普通会话分组 */
export function sessionDayGroup(updatedAt: string): "today" | "yesterday" | "earlier" {
  const t = new Date(updatedAt).getTime();
  if (Number.isNaN(t)) return "earlier";
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (t >= start) return "today";
  if (t >= start - 86400000) return "yesterday";
  return "earlier";
}
