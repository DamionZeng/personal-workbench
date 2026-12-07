import { api } from "../../../api";
import { useApp } from "../../../store";
import type { Task } from "../../../types";
import type { ToolSpec } from "../../types";

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
const num = (v: unknown, fallback = 0) => (typeof v === "number" ? v : fallback);
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

const updateTasks: ToolSpec = {
  name: "update_tasks",
  description:
    "批量修改多条任务。按 ids 一次修改状态、日期、时间、优先级或标签，比逐条 update_task 更省调用。",
  whenToUse: "需要同时修改多条任务，例如把一批任务挪到明天、批量完成或批量加标签。",
  whenNotToUse: "只改一条任务时用 update_task。",
  parameters: obj(
    {
      ids: { type: "array", items: { type: "string" }, description: "任务 id 列表" },
      status: { type: "string", enum: ["todo", "done"] },
      due_date: { type: ["string", "null"], description: "YYYY-MM-DD，null 表示清空" },
      due_time: { type: ["string", "null"], description: "HH:mm，null 表示清空" },
      priority: { type: "number" },
      list_id: { type: ["string", "null"], description: "任务清单 id，null 表示移出清单" },
      add_tags: { type: "array", items: { type: "string" } },
      remove_tags: { type: "array", items: { type: "string" } },
    },
    ["ids"],
  ),
  risk: "write",
  resultBudget: 1_500,
  summarize: (a) => `批量修改 ${strList(a.ids).length} 条任务`,
  run: async (a) => {
    const ids = strList(a.ids).slice(0, 100);
    if (ids.length === 0) throw new Error("缺少任务 id");
    const addTags = strList(a.add_tags);
    const removeTags = strList(a.remove_tags);
    const updated: { id: string; title: string; status: string; due_date: string | null }[] = [];
    for (const id of ids) {
      const current = await api.taskGet(id);
      const payload: Partial<Task> = {};
      if ("status" in a) payload.status = str(a.status, current.status);
      if ("due_date" in a) payload.due_date = (a.due_date as string | null) ?? null;
      if ("due_time" in a) payload.due_time = (a.due_time as string | null) ?? null;
      if ("priority" in a) payload.priority = num(a.priority, current.priority);
      if ("list_id" in a) payload.list_id = (a.list_id as string | null) ?? null;
      if (addTags.length || removeTags.length) {
        const tags = new Set([...(current.tags ?? []), ...addTags]);
        for (const tag of removeTags) tags.delete(tag);
        payload.tags = [...tags];
      }
      const next = await api.taskUpdate(id, payload);
      updated.push({
        id: next.id,
        title: next.title,
        status: next.status,
        due_date: next.due_date,
      });
    }
    useApp.getState().bump("tasks");
    return { count: updated.length, updated };
  },
};

function keyOf(task: Task, groupBy: string): string {
  if (groupBy === "status") return task.status;
  if (groupBy === "priority") return `P${task.priority}`;
  if (groupBy === "date") return task.due_date ?? "无日期";
  if (groupBy === "tag") return (task.tags ?? []).join("、") || "无标签";
  return "全部";
}

const aggregateTasks: ToolSpec = {
  name: "aggregate_tasks",
  description: "统计任务数量与分布，返回汇总数据而不是原始任务列表。",
  whenToUse: "用户问“有多少条”“按状态/标签/日期分布如何”时。",
  whenNotToUse: "需要具体任务内容时用 list_tasks。",
  parameters: obj({
    view: { type: "string", enum: ["today", "inbox", "all", "week", "completed"] },
    q: { type: "string" },
    tag: { type: "string" },
    group_by: {
      type: "string",
      enum: ["status", "date", "tag", "priority"],
      description: "分组维度，默认 status",
    },
  }),
  risk: "safe",
  readOnly: true,
  resultBudget: 800,
  summarize: (a) => `统计任务（${str(a.group_by, "status")}）`,
  run: async (a) => {
    const groupBy = str(a.group_by, "status");
    const list = await api.taskList({
      view: str(a.view, "all"),
      q: str(a.q),
      tag: str(a.tag),
      sort: "due",
    });
    const groups = new Map<string, number>();
    for (const task of list) {
      const key = keyOf(task, groupBy);
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    const done = list.filter((t) => t.status === "done").length;
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate(),
    ).padStart(2, "0")}`;
    const overdue = list.filter(
      (t) => t.status !== "done" && !!t.due_date && t.due_date < today,
    ).length;
    return {
      total: list.length,
      done,
      open: list.length - done,
      overdue,
      group_by: groupBy,
      groups: [...groups.entries()]
        .map(([key, count]) => ({ key, count }))
        .sort((x, y) => y.count - x.count),
    };
  },
};

export const TASK_BATCH_TOOLS: ToolSpec[] = [updateTasks, aggregateTasks];
