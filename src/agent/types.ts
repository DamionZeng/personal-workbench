export type AgentRisk = "safe" | "write" | "dangerous";

export type ToolStatus = "pending" | "running" | "success" | "error" | "denied";

export interface OpenAiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface StoredMessage {
  id?: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
  createdAt?: string;
  meta?: {
    status?: ToolStatus;
    args?: Record<string, unknown>;
    startedAt?: number;
    endedAt?: number;
    error?: string;
    /** 本轮对话对应的回退快照 id */
    snapshot?: string;
  };
}

export interface ToolRun {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: ToolStatus;
  startedAt: number;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: AgentRisk;
  summarize: (args: Record<string, unknown>) => string;
  run: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface ChatResult {
  content: string;
  toolCalls: OpenAiToolCall[];
  finishReason?: string;
}

export interface AgentCallbacks {
  /** 流式文本增量 */
  onDelta: (text: string) => void;
  /** 一条完整消息（用户 / 助手 / 工具），页面负责追加并落库 */
  onMessage: (message: StoredMessage) => void;
  /** 危险工具审批，返回是否允许 */
  onApproval: (run: ToolRun) => Promise<boolean>;
}
