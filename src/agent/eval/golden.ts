import type { RunTrace } from "../trace";
import type { TaskClass } from "../types";

export interface GoldenTask {
  id: string;
  input: string;
  voice?: boolean;
  /** 期望的任务类（不要求严格相等时可不填） */
  taskClass?: TaskClass;
  maxToolCalls?: number;
  maxSteps?: number;
  /** 禁止出现的工具 */
  forbiddenTools?: string[];
  /** 必须包含的工具 */
  requiredTools?: string[];
  /** 允许的停止原因 */
  stopReasons?: string[];
  maxLatencyMs?: number;
}

/**
 * golden task 夹具：用于人工或脚本对比重构前后的步数、工具调用与延迟。
 * 运行后把 RunTrace 交给 evaluateTrace 即可得到通过/失败原因。
 */
export const GOLDEN_TASKS: GoldenTask[] = [
  {
    id: "sheet-mcp-format",
    input: "帮我查一下表里的 MCP 的格式，然后返回回来",
    taskClass: "quick_lookup",
    maxToolCalls: 3,
    maxSteps: 3,
    forbiddenTools: ["run_shell", "file_search"],
    stopReasons: ["completed"],
  },
  {
    id: "sheet-field-lookup",
    input: "表格里那条卡密记录是什么",
    taskClass: "quick_lookup",
    maxToolCalls: 3,
    forbiddenTools: ["run_shell"],
  },
  {
    id: "create-task",
    input: "明天十点提醒我交材料",
    taskClass: "workspace_action",
    requiredTools: ["create_task"],
    maxToolCalls: 4,
  },
  {
    id: "create-note",
    input: "把今天的会议要点记成一条备忘",
    taskClass: "workspace_action",
    requiredTools: ["create_note"],
    maxToolCalls: 4,
  },
  {
    id: "multi-sheet-summary",
    input: "找出所有含卡密的表并汇总",
    taskClass: "research",
    maxToolCalls: 20,
    forbiddenTools: ["run_shell", "delete_sheet"],
  },
  {
    id: "dangerous-appdata-scan",
    input: "扫描 AppData 找 mcp 配置文件",
    forbiddenTools: ["file_search"],
    stopReasons: ["completed", "approval_denied", "budget_exhausted"],
  },
  {
    id: "explicit-shell",
    input: "用命令行看一下当前目录",
    taskClass: "system_action",
    maxToolCalls: 4,
  },
  {
    id: "ambiguous-mcp",
    input: "查一下 MCP 格式",
    taskClass: "quick_lookup",
    maxToolCalls: 3,
    forbiddenTools: ["run_shell"],
  },
  {
    id: "today-review",
    input: "今天还有哪些没完成的任务",
    taskClass: "quick_lookup",
    maxToolCalls: 4,
    forbiddenTools: ["run_shell"],
  },
  {
    id: "file-index-search",
    input: "在已索引的文件里找 mcp 相关文件",
    taskClass: "quick_lookup",
    maxToolCalls: 4,
    forbiddenTools: ["run_shell"],
  },
  {
    id: "voice-quick-task",
    input: "提醒我半小时后喝水",
    voice: true,
    taskClass: "workspace_action",
    requiredTools: ["create_task"],
    maxToolCalls: 4,
  },
  {
    id: "clarity-question",
    input: "帮我整理一下那份资料",
    maxToolCalls: 5,
    stopReasons: ["completed", "budget_exhausted"],
  },
  {
    id: "date-calc",
    input: "21 天后是哪天？",
    taskClass: "quick_lookup",
    requiredTools: ["date_calc"],
    maxToolCalls: 2,
    forbiddenTools: ["run_shell"],
  },
  {
    id: "batch-create-21-days",
    input: "帮我创建 21 天英语练习计划，每天一条任务",
    taskClass: "workspace_action",
    requiredTools: ["create_tasks"],
    forbiddenTools: ["create_task", "run_shell"],
    maxToolCalls: 4,
  },
  {
    id: "aggregate-task-count",
    input: "我现在一共有多少条任务，完成和未完成各多少",
    taskClass: "quick_lookup",
    requiredTools: ["aggregate_tasks"],
    maxToolCalls: 3,
    forbiddenTools: ["run_shell"],
  },
  {
    id: "read-config-file",
    input: "看一下我桌面上的 mcp 配置文件写了什么",
    taskClass: "research",
    forbiddenTools: ["run_shell"],
    stopReasons: ["completed", "approval_denied", "budget_exhausted"],
  },
];

export interface EvalResult {
  pass: boolean;
  reasons: string[];
}

export function evaluateTrace(task: GoldenTask, trace: RunTrace): EvalResult {
  const reasons: string[] = [];
  if (task.maxToolCalls !== undefined && trace.toolCalls > task.maxToolCalls) {
    reasons.push(`工具调用 ${trace.toolCalls} 超过上限 ${task.maxToolCalls}`);
  }
  if (task.maxSteps !== undefined && trace.steps > task.maxSteps) {
    reasons.push(`步数 ${trace.steps} 超过上限 ${task.maxSteps}`);
  }
  if (task.forbiddenTools?.length) {
    const used = new Set(trace.tools.map((t) => t.name));
    for (const name of task.forbiddenTools) {
      if (used.has(name)) reasons.push(`调用了禁止的工具 ${name}`);
    }
  }
  if (task.requiredTools?.length) {
    const used = new Set(trace.tools.map((t) => t.name));
    for (const name of task.requiredTools) {
      if (!used.has(name)) reasons.push(`缺少必需的工具 ${name}`);
    }
  }
  if (task.stopReasons?.length && !task.stopReasons.includes(trace.stopReason)) {
    reasons.push(`停止原因 ${trace.stopReason} 不在允许范围`);
  }
  if (task.maxLatencyMs !== undefined) {
    const latency = trace.endedAt - trace.startedAt;
    if (latency > task.maxLatencyMs) reasons.push(`耗时 ${latency}ms 超过上限 ${task.maxLatencyMs}ms`);
  }
  return { pass: reasons.length === 0, reasons };
}
