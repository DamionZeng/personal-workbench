import { useApp } from "../../../store";
import type { DataDomain } from "../../../store";
import type { Task } from "../../../types";

/** 写操作后只刷新受影响的数据域 */
export const bump = (domain: DataDomain | DataDomain[]) => useApp.getState().bump(domain);

export const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
export const num = (v: unknown, fallback = 0) => (typeof v === "number" ? v : fallback);
export const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
export const pick = <T,>(args: Record<string, unknown>, key: string, current: T): T =>
  key in args ? (args[key] as T) : current;

/** 概览里的任务字段是精简版，这里用结构兼容的最小类型 */
export type TaskLike = Pick<Task, "id" | "title" | "status" | "due_date" | "due_time" | "priority"> & {
  tags?: string[];
};

export type NoteLike = {
  id: string;
  title: string;
  summary?: string;
  pinned?: number;
  updated_at: string;
  tags?: string[];
};

export function slimTask(t: TaskLike) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    due_date: t.due_date,
    due_time: t.due_time,
    priority: t.priority,
    tags: t.tags ?? [],
  };
}

export function slimNote(n: NoteLike) {
  return {
    id: n.id,
    title: n.title,
    summary: n.summary,
    pinned: n.pinned,
    updated_at: n.updated_at,
    tags: n.tags ?? [],
  };
}
