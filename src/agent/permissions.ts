import type { AgentMode, RunPolicy, ToolSpec } from "./types";

const ALLOW_PREFIX = "workbench.agent.allow.";

export function allowKey(name: string) {
  return `${ALLOW_PREFIX}${name}`;
}

export function isToolAlwaysAllowed(name: string) {
  try {
    return localStorage.getItem(allowKey(name)) === "1";
  } catch {
    return false;
  }
}

export function setToolAlwaysAllowed(name: string, allowed = true) {
  try {
    if (allowed) localStorage.setItem(allowKey(name), "1");
    else localStorage.removeItem(allowKey(name));
  } catch {
    /* ignore */
  }
}

function commandRuleKey(command: string, cwd?: string) {
  const raw = `${cwd ?? ""}::${command.trim().replace(/\s+/g, " ").toLowerCase()}`;
  let hash = 0;
  for (let i = 0; i < raw.length; i++) hash = (hash * 31 + raw.charCodeAt(i)) | 0;
  return `workbench.agent.allow.cmd.${Math.abs(hash).toString(36)}`;
}

export function isCommandAlwaysAllowed(command: string, cwd?: string) {
  try {
    return localStorage.getItem(commandRuleKey(command, cwd)) === "1";
  } catch {
    return false;
  }
}

export function setCommandAlwaysAllowed(command: string, cwd?: string, allowed = true) {
  try {
    if (allowed) localStorage.setItem(commandRuleKey(command, cwd), "1");
    else localStorage.removeItem(commandRuleKey(command, cwd));
  } catch {
    /* ignore */
  }
}

/** 工具是否只读：显式声明优先，否则按 risk 推导 */
export function isReadOnlyTool(tool: ToolSpec): boolean {
  return tool.readOnly ?? tool.risk === "safe";
}

export function isParallelSafe(tool: ToolSpec): boolean {
  return tool.parallelSafe ?? isReadOnlyTool(tool);
}

const DESTRUCTIVE_COMMANDS = [
  "format ",
  "diskpart",
  "bcdedit",
  "shutdown",
  "reg delete",
  "reg add",
  "net user",
  "takeown",
  "icacls",
  "remove-item -recurse",
  "rm -rf",
  "del /f",
  "rd /s",
  "set-executionpolicy",
  "schtasks",
  "wmic ",
  "netsh ",
];

const PRIVILEGE_PATTERNS = [
  "start-process -verb runas",
  "runas ",
  "sudo ",
  "invoke-expression",
  "iex ",
  "downloadstring",
  "curl ",
  "wget ",
];

const BROAD_ROOTS = [
  "%appdata%",
  "$env:appdata",
  "appdata\\roaming",
  "appdata\\local",
  "%userprofile%",
  "$env:userprofile",
  "c:\\users",
  "c:/users",
];

const SCAN_HINTS = [
  "-recurse",
  " -r ",
  "get-childitem",
  "gci ",
  "dir /s",
  "dir c:\\",
  "find /",
  "where /r",
  "rg ",
  "findstr ",
  "select-string",
];

const SAFE_COMMAND_BASES = [
  "dir",
  "ls",
  "type",
  "cat",
  "echo",
  "where",
  "get-childitem",
  "get-content",
  "get-process",
  "get-service",
  "test-path",
  "select-string",
  "git",
  "node",
  "npm",
  "pnpm",
  "yarn",
  "python",
  "python3",
  "pip",
  "cargo",
  "go",
  "java",
  "mvn",
  "gradle",
];

export function commandBase(command: string): string {
  const cleaned = command.trim();
  const first = cleaned.split(/\s+/)[0] ?? "";
  const base = first
    .replace(/^["']|["']$/g, "")
    .split(/[\\/]/)
    .pop() ?? "";
  return base.replace(/\.exe$/i, "").toLowerCase();
}

export interface CommandInspection {
  base: string;
  destructive?: string;
  privileged?: string;
  broadScan?: string;
  safeBase: boolean;
}

export function inspectCommand(command: string): CommandInspection {
  const lower = command.toLowerCase();
  const destructive = DESTRUCTIVE_COMMANDS.find((k) => lower.includes(k));
  const privileged = PRIVILEGE_PATTERNS.find((k) => lower.includes(k));
  const root = BROAD_ROOTS.find((k) => lower.includes(k));
  const scan = SCAN_HINTS.find((k) => lower.includes(k));
  const broadScan =
    root && scan ? `禁止递归扫描 ${root}` : root && /(dir|gci|get-childitem|find|where)/.test(lower)
      ? `禁止扫描 ${root}`
      : undefined;
  const base = commandBase(command);
  return {
    base,
    destructive,
    privileged,
    broadScan,
    safeBase: SAFE_COMMAND_BASES.includes(base),
  };
}

/** 检查 args 中是否包含对敏感目录的扫描 */
export function inspectArgsForPaths(args: Record<string, unknown>): string | null {
  const target = [args.path, args.scope, args.cwd, args.dir, args.command]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .join(" ")
    .toLowerCase();
  if (!target) return null;
  const root = BROAD_ROOTS.find((k) => target.includes(k));
  if (!root) return null;
  if (SCAN_HINTS.some((k) => target.includes(k)) || /\b(c:|d:)\\?\s*$/.test(target)) {
    return `禁止递归扫描 ${root}`;
  }
  return null;
}

export interface PermissionDecision {
  action: "allow" | "ask" | "deny";
  reason?: string;
}

function askReason(tool: ToolSpec): string {
  if (tool.name === "run_shell") return "执行 PowerShell 命令可能修改系统或文件";
  if (tool.risk === "dangerous") return "该操作可能删除或覆盖数据，且部分操作无法撤销";
  return "该操作会修改工作台数据";
}

/**
 * 根据权限模式、风险等级与已授权规则，判断某个工具调用是自动允许、需要确认还是拒绝。
 */
export function evaluatePermission(
  tool: ToolSpec,
  args: Record<string, unknown>,
  policy: RunPolicy,
  dynamicAllowed?: Set<string>,
): PermissionDecision {
  if (tool.name === "ask_user" || tool.name === "plan_tasks") {
    return { action: "allow" };
  }
  if (policy.deniedTools?.includes(tool.name)) {
    return { action: "deny", reason: "当前任务已禁用该工具" };
  }
  const allowedList = policy.allowedTools;
  const skillAllowed = dynamicAllowed?.has(tool.name) ?? false;
  if (allowedList && !allowedList.includes(tool.name) && !skillAllowed) {
    return { action: "deny", reason: "当前任务类型不允许使用该工具" };
  }
  if (dynamicAllowed && dynamicAllowed.size > 0 && !dynamicAllowed.has(tool.name)) {
    return { action: "deny", reason: "当前技能限定了可用工具范围" };
  }

  const readOnly = isReadOnlyTool(tool);
  const mode: AgentMode = policy.mode;

  if (tool.name === "run_shell") {
    if (!policy.allowShell) {
      return {
        action: "deny",
        reason: "当前任务不需要执行命令；请使用专用的搜索 / 读取工具",
      };
    }
    if (policy.voiceMode) {
      return { action: "deny", reason: "语音模式无法确认命令，请到主窗口执行" };
    }
    const inspected = inspectCommand(String(args.command ?? ""));
    if (inspected.destructive) {
      return { action: "deny", reason: `命令包含受限制的操作「${inspected.destructive.trim()}」` };
    }
    if (inspected.privileged) {
      return { action: "deny", reason: `命令包含提权或远程执行「${inspected.privileged.trim()}」` };
    }
    if (inspected.broadScan) {
      return { action: "deny", reason: inspected.broadScan };
    }
    if (isCommandAlwaysAllowed(String(args.command ?? ""), args.cwd as string | undefined)) {
      return { action: "allow", reason: "该命令已授权" };
    }
    return {
      action: "ask",
      reason: inspected.safeBase
        ? `执行命令「${inspected.base}」需要确认`
        : `执行未登记的命令「${inspected.base}」需要确认`,
    };
  }

  if (readOnly) return { action: "allow" };

  if (mode === "plan") {
    return { action: "deny", reason: "当前为计划模式，只允许读取，不执行写入" };
  }
  if (tool.trusted && tool.risk !== "dangerous") {
    return { action: "allow", reason: "该工具已设为自动批准" };
  }
  if (policy.voiceMode && tool.risk === "dangerous") {
    return { action: "deny", reason: "语音模式无法确认危险操作，请到主窗口执行" };
  }
  if (tool.risk === "dangerous") {
    return { action: "ask", reason: askReason(tool) };
  }
  if (mode === "read-only") {
    return { action: "ask", reason: "只读任务中的写入操作需要你确认" };
  }
  // ask / trusted：低风险写入自动执行，删除、覆盖、命令等高风险操作已在上方拦下
  return { action: "allow", reason: "低风险写入" };
}

/** 旧参数签名：只按工具名判断是否需要审批（兼容层使用） */
export function needsApproval(tool: ToolSpec) {
  return tool.risk === "dangerous" && !isToolAlwaysAllowed(tool.name);
}
