import type { RunPolicy, TaskClass, ToolSpec } from "./types";
import { isReadOnlyTool } from "./permissions";

interface PolicySeed {
  mode: RunPolicy["mode"];
  maxSteps: number;
  maxToolCalls: number;
  maxWallMs: number;
  parallelReads: boolean;
  allowShell: boolean;
}

const SEEDS: Record<Exclude<TaskClass, "voice_command">, PolicySeed> = {
  quick_lookup: {
    mode: "read-only",
    maxSteps: 3,
    maxToolCalls: 3,
    maxWallMs: 15_000,
    parallelReads: true,
    allowShell: false,
  },
  workspace_action: {
    mode: "ask",
    maxSteps: 8,
    maxToolCalls: 12,
    maxWallMs: 60_000,
    parallelReads: true,
    allowShell: false,
  },
  research: {
    mode: "read-only",
    maxSteps: 12,
    maxToolCalls: 20,
    maxWallMs: 120_000,
    parallelReads: true,
    allowShell: false,
  },
  system_action: {
    mode: "ask",
    maxSteps: 6,
    maxToolCalls: 8,
    maxWallMs: 90_000,
    parallelReads: false,
    allowShell: true,
  },
};

const LABELS: Record<TaskClass, string> = {
  quick_lookup: "快速查询",
  workspace_action: "工作台操作",
  research: "调研汇总",
  system_action: "系统操作",
  voice_command: "语音指令",
};

export function policyForTask(taskClass: TaskClass, voiceMode = false): RunPolicy {
  const base = taskClass === "voice_command" ? "workspace_action" : taskClass;
  const seed = SEEDS[base] ?? SEEDS.workspace_action;
  return {
    taskClass,
    mode: seed.mode,
    maxSteps: seed.maxSteps,
    maxToolCalls: seed.maxToolCalls,
    maxWallMs: seed.maxWallMs,
    parallelReads: seed.parallelReads,
    allowShell: seed.allowShell,
    voiceMode,
  };
}

export function policyLabel(taskClass: TaskClass): string {
  return LABELS[taskClass] ?? taskClass;
}

const ALWAYS_AVAILABLE = new Set([
  "ask_user",
  "plan_tasks",
  "load_skill",
  "read_skill_file",
]);

/** 按策略裁剪注入给模型的工具，减少无关工具干扰 */
export function selectToolsForPolicy(tools: ToolSpec[], policy: RunPolicy): ToolSpec[] {
  return tools.filter((tool) => {
    if (ALWAYS_AVAILABLE.has(tool.name)) return true;
    if (policy.deniedTools?.includes(tool.name)) return false;
    if (tool.name === "run_shell" && !policy.allowShell) return false;
    if (policy.allowedTools && !policy.allowedTools.includes(tool.name)) return false;
    if (policy.mode === "read-only" || policy.mode === "plan") {
      return isReadOnlyTool(tool);
    }
    return true;
  });
}

/** 给系统提示词用的任务策略片段 */
export function describePolicy(policy: RunPolicy): string {
  const lines = [
    `当前任务类型：${policyLabel(policy.taskClass)}（${policy.taskClass}）`,
    `可用步数：最多 ${policy.maxSteps} 步模型往返、${policy.maxToolCalls} 次工具调用。`,
  ];
  if (policy.taskClass === "quick_lookup") {
    lines.push(
      "这是一次简单查询：优先一次搜索 + 一次读取就回答；找到答案立即停止，不要验证式扩展。",
      "禁止执行 PowerShell 命令，也不要扫描本地磁盘或 AppData。",
    );
  }
  if (policy.taskClass === "research") {
    lines.push("多源搜索时先明确要覆盖的范围，结果够用就总结，不要无限扩大。");
  }
  if (policy.taskClass === "system_action") {
    lines.push("系统命令与危险操作会由用户确认；被拒绝时如实说明并给出替代方案。");
  }
  if (policy.mode === "read-only") {
    lines.push("本轮以只读为主，不要尝试写入。");
  }
  return lines.join("\n");
}
