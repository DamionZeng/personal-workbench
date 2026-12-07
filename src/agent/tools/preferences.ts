import { useApp } from "../../store";
import type { ToolSpec } from "../types";
import { BUILTIN_TOOLS } from "./builtin";
import { BUILTIN_TOOL_META } from "./builtin/tool-meta";

export const DISABLED_TOOLS_KEY = "disabled_tools";

export function parseDisabledTools(raw?: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

export function getDisabledTools(settings?: Record<string, string>): Set<string> {
  const source = settings ?? useApp.getState().settings;
  return parseDisabledTools(source?.[DISABLED_TOOLS_KEY]);
}

export function getEnabledBuiltinTools(disabled?: Set<string>): ToolSpec[] {
  const off = disabled ?? getDisabledTools();
  if (off.size === 0) return BUILTIN_TOOLS;
  return BUILTIN_TOOLS.filter(
    (tool) => !off.has(tool.name) || BUILTIN_TOOL_META[tool.name]?.core === true,
  );
}

export async function setBuiltinToolEnabled(name: string, enabled: boolean): Promise<void> {
  if (!enabled && BUILTIN_TOOL_META[name]?.core) {
    throw new Error("核心工具不能关闭");
  }
  const current = getDisabledTools();
  if (enabled) current.delete(name);
  else current.add(name);
  await useApp.getState().updateSetting(DISABLED_TOOLS_KEY, JSON.stringify([...current]));
}

export async function resetBuiltinTools(): Promise<void> {
  await useApp.getState().updateSetting(DISABLED_TOOLS_KEY, "[]");
}
