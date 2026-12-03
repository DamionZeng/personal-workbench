import type { AgentCallbacks, AgentEvent } from "./types";

export type Emit = (event: AgentEvent) => void;

/**
 * 统一事件出口。语音模式只保留“最终结果”相关事件，
 * 工具过程、计划变更与中间文本不会进入播报链路。
 */
export function createEmitter(callbacks: AgentCallbacks, voiceMode: boolean): Emit {
  return (event) => {
    if (voiceMode) {
      if (
        event.type === "assistant_delta" ||
        event.type === "tool_started" ||
        event.type === "tool_finished" ||
        event.type === "plan_updated"
      ) {
        return;
      }
    }
    try {
      callbacks.onEvent?.(event);
    } catch {
      /* 事件订阅失败不影响主流程 */
    }
  };
}
