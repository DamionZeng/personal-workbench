import type { RunPolicy, StopReason, TaskClass, TokenUsage, ToolStatus } from "./types";

export interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  status: ToolStatus | "blocked";
  startedAt: number;
  endedAt: number;
  ms: number;
  reason?: string;
}

export interface RunTrace {
  runId: string;
  sessionId?: string;
  taskClass: TaskClass;
  policy: RunPolicy;
  startedAt: number;
  endedAt: number;
  steps: number;
  toolCalls: number;
  usage?: TokenUsage;
  stopReason: StopReason;
  tools: ToolTrace[];
  answerChars: number;
}

const MAX_RECENT = 20;
let last: RunTrace | null = null;
let recent: RunTrace[] = [];
const listeners = new Set<() => void>();

function sync() {
  listeners.forEach((fn) => fn());
}

export const traceStore = {
  record(trace: RunTrace) {
    last = trace;
    recent = [trace, ...recent].slice(0, MAX_RECENT);
    // 便于开发面板 / 控制台直接查看最近一次运行
    try {
      (window as unknown as { __agentLastTrace?: RunTrace }).__agentLastTrace = trace;
    } catch {
      /* ignore */
    }
    sync();
  },
  getLast(): RunTrace | null {
    return last;
  },
  getRecent(): RunTrace[] {
    return recent;
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
};

export function newRunId() {
  return `run_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
