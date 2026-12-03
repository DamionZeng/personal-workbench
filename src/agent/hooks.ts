import { inspectArgsForPaths, inspectCommand } from "./permissions";
import type { RunPolicy, ToolOutcome, ToolSpec } from "./types";

export interface PreHookContext {
  tool: ToolSpec;
  args: Record<string, unknown>;
  policy: RunPolicy;
  signature: string;
  /** 同一签名已执行次数 */
  repeatCount: number;
  previous?: ToolOutcome;
}

export interface HookResult {
  action?: "allow" | "ask" | "deny";
  reason?: string;
  /** 允许 Hook 修正参数 */
  args?: Record<string, unknown>;
  /** 短路：直接使用该结果，不再执行工具 */
  outcome?: ToolOutcome;
}

export type PreToolHook = (ctx: PreHookContext) => HookResult | void;

export interface PostHookContext {
  tool: ToolSpec;
  args: Record<string, unknown>;
  outcome: ToolOutcome;
}

export type PostToolHook = (ctx: PostHookContext) => ToolOutcome | void;

function redactText(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, "sk-***")
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{10,}/gi, "$1***")
    .replace(
      /((?:api[_-]?key|token|secret|password)\s*[=:]\s*)["']?[^\s"',;}]{6,}/gi,
      "$1***",
    );
}

function redactDeep(value: unknown, depth = 0): unknown {
  if (depth > 6) return value;
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactDeep(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** 拦截对 AppData / UserProfile / 盘符根的递归扫描 */
const guardPaths: PreToolHook = ({ args }) => {
  const reason = inspectArgsForPaths(args);
  if (reason) return { action: "deny", reason };
  return undefined;
};

/** 拦截提权与破坏性命令（与 Rust 侧白名单互为兜底） */
const guardCommands: PreToolHook = ({ tool, args }) => {
  if (tool.name !== "run_shell") return undefined;
  const command = String(args.command ?? "");
  const inspected = inspectCommand(command);
  if (inspected.destructive) {
    return { action: "deny", reason: `命令包含受限制的操作「${inspected.destructive.trim()}」` };
  }
  if (inspected.privileged) {
    return { action: "deny", reason: `命令包含提权或远程执行「${inspected.privileged.trim()}」` };
  }
  if (inspected.broadScan) return { action: "deny", reason: inspected.broadScan };
  return undefined;
};

/** 相同工具 + 参数重复调用时直接返回上次结果，避免模型原地打转 */
const dedupe: PreToolHook = ({ repeatCount, previous, tool }) => {
  if (repeatCount < 2 || !previous) return undefined;
  return {
    action: "allow",
    outcome: {
      ok: previous.ok,
      summary: `该调用已执行过，结果未变化：${previous.summary}`,
      data: previous.data,
      truncated: previous.truncated,
      error: previous.error,
    },
    reason: `重复调用 ${tool.name}`,
  };
};

/** 结果脱敏：API Key、Token、密码不进入上下文 */
const redactSecrets: PostToolHook = ({ outcome }) => ({
  ...outcome,
  summary: redactText(outcome.summary),
  data: redactDeep(outcome.data),
});

export const defaultPreHooks: PreToolHook[] = [guardPaths, guardCommands, dedupe];
export const defaultPostHooks: PostToolHook[] = [redactSecrets];

export function runPreHooks(
  ctx: PreHookContext,
  hooks: PreToolHook[] = defaultPreHooks,
): HookResult {
  for (const hook of hooks) {
    const result = hook(ctx);
    if (result) return result;
  }
  return {};
}

export function runPostHooks(
  ctx: PostHookContext,
  hooks: PostToolHook[] = defaultPostHooks,
): ToolOutcome {
  let outcome = ctx.outcome;
  for (const hook of hooks) {
    const next = hook({ ...ctx, outcome });
    if (next) outcome = next;
  }
  return outcome;
}

export function callSignature(name: string, args: Record<string, unknown>): string {
  let body = "";
  try {
    body = JSON.stringify(args, Object.keys(args).sort());
  } catch {
    body = String(args);
  }
  return `${name}:${body}`;
}
