export type AgentRisk = "safe" | "write" | "dangerous";

export type ToolStatus = "pending" | "running" | "success" | "error" | "denied";

/** 任务分类：决定预算、工具范围与审批策略 */
export type TaskClass =
  | "quick_lookup"
  | "workspace_action"
  | "research"
  | "system_action"
  | "voice_command";

/** 权限模式 */
export type AgentMode = "read-only" | "ask" | "trusted" | "plan";

/** 停止原因 */
export type StopReason =
  | "completed"
  | "budget_exhausted"
  | "loop_detected"
  | "approval_denied"
  | "user_aborted"
  | "error";

export interface RunPolicy {
  taskClass: TaskClass;
  mode: AgentMode;
  maxSteps: number;
  maxToolCalls: number;
  maxWallMs: number;
  maxTokens?: number;
  /** 进一步收窄工具范围（如技能声明的 allowed_tools） */
  allowedTools?: string[];
  deniedTools?: string[];
  /** 只读工具是否并行执行 */
  parallelReads: boolean;
  /** 是否允许 run_shell（quick_lookup 默认禁止） */
  allowShell: boolean;
  /** 语音入口：没有审批 UI，危险操作一律拒绝 */
  voiceMode: boolean;
}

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
    /** 工具结果的短摘要，用于上下文压缩 */
    summary?: string;
    /** 本轮结束时的停止原因（仅最终助手消息） */
    stopReason?: StopReason;
    /** 审批原因，用于 UI 展示 */
    reason?: string;
  };
}

export interface ToolRun {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: ToolStatus;
  startedAt: number;
  /** 风险等级，供审批 UI 展示 */
  risk?: AgentRisk;
  /** 为什么需要确认 */
  reason?: string;
}

/** 工具执行的结构化结果：模型默认只看到 summary */
export interface ToolOutcome {
  ok: boolean;
  summary: string;
  data?: unknown;
  truncated?: boolean;
  error?: string;
}

export interface AskOption {
  label: string;
  description?: string;
  /** 回传给模型的值，缺省用 label */
  value?: string;
}

export interface AskRequest {
  question: string;
  options: AskOption[];
  allowMultiple?: boolean;
  allowCustom?: boolean;
  /** 补充上下文，帮助用户理解为什么问 */
  context?: string;
}

export interface PlanTodo {
  id: string;
  title: string;
  status: "pending" | "running" | "done";
}

/** 执行工具时可用的运行时能力（ask_user / plan_tasks 使用） */
export interface ToolContext {
  signal: AbortSignal;
  ask: (req: AskRequest) => Promise<string[]>;
  plan: (todos: PlanTodo[]) => void;
  voiceMode: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  risk: AgentRisk;
  /** 何时使用（写入工具描述，帮助模型选择） */
  whenToUse?: string;
  /** 何时不要使用 */
  whenNotToUse?: string;
  /** 是否只读；缺省由 risk === "safe" 推导 */
  readOnly?: boolean;
  /** 只读调用是否可并行 */
  parallelSafe?: boolean;
  /** 用户已授权自动执行（如 MCP 服务开启 auto_approve）；危险操作仍需确认 */
  trusted?: boolean;
  /** 单个工具结果的字符预算 */
  resultBudget?: number;
  examples?: string[];
  summarize: (args: Record<string, unknown>) => string;
  run: (args: Record<string, unknown>, ctx?: ToolContext) => Promise<unknown>;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatResult {
  content: string;
  toolCalls: OpenAiToolCall[];
  finishReason?: string;
  usage?: TokenUsage;
}

export type AgentEvent =
  | { type: "run_started"; runId: string; taskClass: TaskClass; policy: RunPolicy }
  | { type: "assistant_delta"; text: string }
  | { type: "assistant_message"; message: StoredMessage }
  | { type: "tool_started"; call: OpenAiToolCall; risk: AgentRisk; reason?: string }
  | { type: "tool_finished"; call: OpenAiToolCall; result: StoredMessage }
  | { type: "approval_required"; run: ToolRun }
  | { type: "ask_required"; request: AskRequest }
  | { type: "plan_updated"; todos: PlanTodo[] }
  | {
      type: "run_finished";
      answer: string;
      steps: number;
      toolCalls: number;
      usage?: TokenUsage;
      stopReason: StopReason;
      taskClass: TaskClass;
    }
  | { type: "run_failed"; error: string; partialAnswer?: string }
  | { type: "run_aborted" };

export interface AgentCallbacks {
  /** 流式文本增量 */
  onDelta: (text: string) => void;
  /** 一条完整消息（用户 / 助手 / 工具），页面负责追加并落库 */
  onMessage: (message: StoredMessage) => void;
  /** 需要确认的工具，返回是否允许 */
  onApproval: (run: ToolRun) => Promise<boolean>;
  /** 模型需要用户澄清时调用，返回用户选择的选项值 */
  onAsk?: (request: AskRequest) => Promise<string[]>;
  /** 计划 / Todo 更新 */
  onPlan?: (todos: PlanTodo[]) => void;
  /** 统一事件流，UI 与语音共用 */
  onEvent?: (event: AgentEvent) => void;
}
