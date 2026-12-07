import type { AiModelConfig } from "../ai";
import { legacyRunAgent } from "./legacy";
import { orchestrate } from "./orchestrator";
import { mergeTools } from "./tools/merge";
import { getEnabledBuiltinTools } from "./tools/preferences";
import type { AgentCallbacks, RunPolicy, StoredMessage, TaskClass, ToolSpec } from "./types";

export {
  allowKey,
  isToolAlwaysAllowed,
  setToolAlwaysAllowed,
  isCommandAlwaysAllowed,
  setCommandAlwaysAllowed,
} from "./permissions";

const V2_KEY = "workbench.agent.orchestrator.v2";

/** v2 编排默认开启；设为 "0" 可回退到旧版单循环 */
export function isOrchestratorV2Enabled(): boolean {
  try {
    return localStorage.getItem(V2_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setOrchestratorV2(enabled: boolean) {
  try {
    if (enabled) localStorage.removeItem(V2_KEY);
    else localStorage.setItem(V2_KEY, "0");
  } catch {
    /* ignore */
  }
}

export interface RunAgentOptions {
  systemPrompt: string;
  history: StoredMessage[];
  text: string;
  model: AiModelConfig;
  signal: AbortSignal;
  callbacks: AgentCallbacks;
  tools?: ToolSpec[];
  /** 附加到本轮用户消息上的元信息（如回退快照 id） */
  turnMeta?: StoredMessage["meta"];
  /** 可选：显式指定运行策略；不传时由 Router 自动分类 */
  policy?: RunPolicy;
  taskClass?: TaskClass;
  voiceMode?: boolean;
  sessionId?: string;
  /** 关闭模型分类，只走确定性规则 */
  modelRouting?: boolean;
  /** 显式指定被关闭的内置工具（桌宠等独立窗口使用） */
  disabledTools?: string[];
}

export async function runAgent(opts: RunAgentOptions): Promise<void> {
  const extraTools = opts.tools ?? [];
  const disabled = opts.disabledTools ? new Set(opts.disabledTools) : undefined;
  const tools = mergeTools(getEnabledBuiltinTools(disabled), extraTools);
  if (isOrchestratorV2Enabled()) {
    await orchestrate({ ...opts, tools });
    return;
  }
  await legacyRunAgent({ ...opts, tools });
}
