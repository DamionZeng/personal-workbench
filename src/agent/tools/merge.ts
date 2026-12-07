import type { ToolSpec } from "../types";

/**
 * 合并内置工具与扩展工具（技能 / MCP）。
 * 内置工具优先；同名扩展工具会被跳过，避免扩展覆盖核心能力。
 */
export function mergeTools(builtin: ToolSpec[], extras: ToolSpec[] = []): ToolSpec[] {
  if (extras.length === 0) return builtin;
  const names = new Set(builtin.map((t) => t.name));
  const merged = [...builtin];
  for (const tool of extras) {
    if (names.has(tool.name)) {
      console.warn(`[agent] 扩展工具与内置工具同名，已跳过：${tool.name}`);
      continue;
    }
    names.add(tool.name);
    merged.push(tool);
  }
  return merged;
}
