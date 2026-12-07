import { api } from "../../../api";
import { useApp } from "../../../store";
import type { Subtask, Task } from "../../../types";
import type { ToolSpec } from "../../types";
import { bump, num, obj, pick, slimNote, slimTask, str, strList } from "./shared";

const toSubtasks = (v: unknown): Subtask[] => {
  if (!Array.isArray(v)) return [];
  const out: Subtask[] = [];
  for (const raw of v) {
    const item = (raw ?? {}) as Record<string, unknown>;
    const title = str(item.title).trim();
    if (!title) continue;
    out.push({
      id: str(item.id).trim() || crypto.randomUUID(),
      title,
      done: item.done === true,
    });
  }
  return out;
};

export const TASK_TOOLS: ToolSpec[] = [
  {
    name: "get_overview",
    description: "获取工作台概览：待办/逾期任务、数据统计、今日任务、最近备忘、未读提醒数。",
    parameters: obj({}),
    risk: "safe",
    summarize: () => "读取工作台概览",
    run: async () => {
      const [dash, unread] = await Promise.all([api.dashboard(7), api.reminderUnread()]);
      return {
        stats: dash.stats,
        overdue_count: dash.overdue_count,
        today_tasks: dash.today_tasks.map(slimTask),
        recent_notes: dash.recent_notes.slice(0, 5).map(slimNote),
        unread_reminders: unread,
      };
    },
  },
  {
    name: "list_tasks",
    description: "按视图查询任务列表。view 可选 today / inbox / all / week / completed；可用关键词与标签过滤。",
    parameters: obj({
      view: { type: "string", enum: ["today", "inbox", "all", "week", "completed"] },
      q: { type: "string" },
      tag: { type: "string" },
    }),
    risk: "safe",
    summarize: (a) => `查询任务（${str(a.view, "today")}）`,
    run: async (a) => {
      const list = await api.taskList({
        view: str(a.view, "today"),
        q: str(a.q),
        tag: str(a.tag),
        sort: "due",
      });
      return list.slice(0, 100).map(slimTask);
    },
  },
  {
    name: "get_task",
    description: "按 id 获取任务详情（含备注、子任务、标签）。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "safe",
    summarize: (a) => `查看任务 ${str(a.id)}`,
    run: async (a) => api.taskGet(str(a.id)),
  },
  {
    name: "create_task",
    description: "新建单条任务。只有 title 必填；日期用 YYYY-MM-DD，时间用 HH:mm。创建多条时请改用 create_tasks。",
    parameters: obj(
      {
        title: { type: "string" },
        notes: { type: "string" },
        due_date: { type: ["string", "null"] },
        due_time: { type: ["string", "null"] },
        priority: { type: "number" },
        tags: { type: "array", items: { type: "string" } },
        list_id: { type: "string", description: "任务清单 id" },
        repeat_rule: {
          type: "string",
          enum: ["daily", "weekdays", "weekly", "monthly", "yearly"],
          description: "重复规则",
        },
        remind_offset: { type: "number", description: "提前多少分钟提醒" },
        subtasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              done: { type: "boolean" },
            },
            required: ["title"],
          },
        },
      },
      ["title"],
    ),
    risk: "write",
    summarize: (a) => `新建任务「${str(a.title)}」`,
    run: async (a) =>
      api.taskCreate({
        title: str(a.title),
        notes: str(a.notes),
        due_date: (a.due_date as string | null) ?? null,
        due_time: (a.due_time as string | null) ?? null,
        priority: num(a.priority),
        tags: strList(a.tags),
        list_id: str(a.list_id) || null,
        repeat_rule: str(a.repeat_rule) || null,
        remind_offset: num(a.remind_offset),
        subtasks: toSubtasks(a.subtasks),
      }),
  },
  {
    name: "create_tasks",
    description:
      "批量新建任务。一次传入 tasks 数组，适合“连续 N 天每天一条”这类批量场景；不要逐条调用 create_task。",
    whenToUse: "需要创建 2 条及以上任务时（如 21 天练习计划、批量待办）。",
    whenNotToUse: "只创建一条任务时用 create_task。",
    parameters: obj(
      {
        tasks: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              notes: { type: "string" },
              due_date: { type: ["string", "null"] },
              due_time: { type: ["string", "null"] },
              priority: { type: "number" },
              tags: { type: "array", items: { type: "string" } },
              list_id: { type: "string" },
              repeat_rule: { type: "string" },
              remind_offset: { type: "number" },
              subtasks: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    title: { type: "string" },
                    done: { type: "boolean" },
                  },
                  required: ["title"],
                },
              },
            },
            required: ["title"],
          },
        },
      },
      ["tasks"],
    ),
    risk: "write",
    resultBudget: 2_000,
    summarize: (a) =>
      `批量新建任务${Array.isArray(a.tasks) ? `（${a.tasks.length} 条）` : ""}`,
    run: async (a) => {
      const rows = Array.isArray(a.tasks) ? a.tasks : [];
      if (!rows.length) throw new Error("tasks 不能为空");
      if (rows.length > 100) throw new Error("单次最多创建 100 条任务");
      const created: Task[] = [];
      for (const raw of rows) {
        const item = (raw ?? {}) as Record<string, unknown>;
        const title = str(item.title).trim();
        if (!title) continue;
        created.push(
          await api.taskCreate({
            title,
            notes: str(item.notes),
            due_date: (item.due_date as string | null) ?? null,
            due_time: (item.due_time as string | null) ?? null,
            priority: num(item.priority),
            tags: strList(item.tags),
            list_id: str(item.list_id) || null,
            repeat_rule: str(item.repeat_rule) || null,
            remind_offset: num(item.remind_offset),
            subtasks: toSubtasks(item.subtasks),
          }),
        );
      }
      return {
        ok: true,
        summary: `已创建 ${created.length} 条任务`,
        data: {
          count: created.length,
          tasks: created.map((t) => ({
            id: t.id,
            title: t.title,
            due_date: t.due_date,
            due_time: t.due_time,
          })),
        },
      };
    },
  },
  {
    name: "update_task",
    description: "修改任务。只需传要改的字段：title / notes / due_date / due_time / priority / tags / list_id / repeat_rule / remind_offset / subtasks。",
    parameters: obj({
      id: { type: "string" },
      title: { type: "string" },
      notes: { type: "string" },
      due_date: { type: ["string", "null"] },
      due_time: { type: ["string", "null"] },
      priority: { type: "number" },
      tags: { type: "array", items: { type: "string" } },
      list_id: { type: ["string", "null"] },
      repeat_rule: { type: ["string", "null"] },
      remind_offset: { type: "number" },
      subtasks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            done: { type: "boolean" },
          },
          required: ["title"],
        },
      },
    }, ["id"]),
    risk: "write",
    summarize: (a) => `修改任务 ${str(a.id)}`,
    run: async (a) => {
      const current = await api.taskGet(str(a.id));
      return api.taskUpdate(str(a.id), {
        title: str(pick(a, "title", current.title)),
        notes: str(pick(a, "notes", current.notes)),
        list_id: "list_id" in a ? ((a.list_id as string | null) ?? null) : current.list_id,
        priority: num(pick(a, "priority", current.priority)),
        due_date: pick(a, "due_date", current.due_date),
        due_time: pick(a, "due_time", current.due_time),
        remind_offset: num(pick(a, "remind_offset", current.remind_offset)),
        repeat_rule: "repeat_rule" in a
          ? ((a.repeat_rule as string | null) ?? null)
          : current.repeat_rule,
        subtasks: "subtasks" in a ? toSubtasks(a.subtasks) : current.subtasks,
        tags: "tags" in a ? strList(a.tags) : current.tags,
      });
    },
  },
  {
    name: "toggle_task",
    description: "将任务标记为完成或未完成。",
    parameters: obj({ id: { type: "string" }, done: { type: "boolean" } }, ["id", "done"]),
    risk: "write",
    summarize: (a) => `${a.done ? "完成" : "恢复"}任务 ${str(a.id)}`,
    run: async (a) => api.taskToggle(str(a.id), Boolean(a.done)),
  },
  {
    name: "delete_task",
    description: "删除任务（进入回收站，可恢复）。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: (a) => `删除任务 ${str(a.id)}`,
    run: async (a) => api.taskDelete(str(a.id)),
  },
  {
    name: "restore_task",
    description: "把回收站里的任务恢复。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "write",
    summarize: (a) => `恢复任务 ${str(a.id)}`,
    run: async (a) => {
      const res = await api.taskRestore(str(a.id));
      bump("tasks");
      return res;
    },
  },
  {
    name: "list_task_lists",
    description: "列出任务清单及各自的任务数。",
    parameters: obj({}),
    risk: "safe",
    summarize: () => "列出任务清单",
    run: async () => api.lists(),
  },
  {
    name: "create_task_list",
    description: "新建任务清单。",
    parameters: obj({ name: { type: "string" } }, ["name"]),
    risk: "write",
    summarize: (a) => `新建清单「${str(a.name)}」`,
    run: async (a) => {
      const res = await api.listCreate(str(a.name));
      await useApp.getState().refreshMeta();
      return res;
    },
  },
  {
    name: "rename_task_list",
    description: "重命名任务清单。",
    parameters: obj({ id: { type: "string" }, name: { type: "string" } }, ["id", "name"]),
    risk: "write",
    summarize: (a) => `重命名清单「${str(a.name)}」`,
    run: async (a) => {
      const res = await api.listRename(str(a.id), str(a.name));
      await useApp.getState().refreshMeta();
      return res;
    },
  },
  {
    name: "delete_task_list",
    description: "删除任务清单；清单里的任务会保留并移出清单。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: (a) => `删除清单 ${str(a.id)}`,
    run: async (a) => {
      const res = await api.listDelete(str(a.id));
      await useApp.getState().refreshMeta();
      bump("tasks");
      return res;
    },
  },
  {
    name: "list_tags",
    description: "列出所有标签及使用次数。",
    parameters: obj({}),
    risk: "safe",
    summarize: () => "列出标签",
    run: async () => api.tags(),
  },
  {
    name: "rename_tag",
    description: "重命名标签。",
    parameters: obj({ id: { type: "string" }, name: { type: "string" } }, ["id", "name"]),
    risk: "write",
    summarize: (a) => `重命名标签「${str(a.name)}」`,
    run: async (a) => {
      const res = await api.tagRename(str(a.id), str(a.name));
      await useApp.getState().refreshMeta();
      return res;
    },
  },
  {
    name: "set_tag_color",
    description: "设置标签颜色（整数色号，0-7 之间）。",
    parameters: obj({ id: { type: "string" }, color: { type: "number" } }, ["id", "color"]),
    risk: "write",
    summarize: (a) => `设置标签颜色 ${num(a.color)}`,
    run: async (a) => {
      const res = await api.tagColor(str(a.id), num(a.color));
      await useApp.getState().refreshMeta();
      return res;
    },
  },
  {
    name: "delete_tag",
    description: "删除标签（相关记录上的该标签会一并移除）。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: (a) => `删除标签 ${str(a.id)}`,
    run: async (a) => {
      const res = await api.tagDelete(str(a.id));
      await useApp.getState().refreshMeta();
      bump(["tasks", "notes"]);
      return res;
    },
  },
  {
    name: "get_profile",
    description: "读取用户个人资料（称呼、头衔、邮箱）。",
    parameters: obj({}),
    risk: "safe",
    summarize: () => "读取个人资料",
    run: async () => {
      const { settings } = await api.settings();
      return {
        name: settings.profile_name ?? "",
        title: settings.profile_title ?? "",
        email: settings.profile_email ?? "",
      };
    },
  },
  {
    name: "update_profile",
    description: "修改用户个人资料：称呼 / 头衔 / 邮箱；只传要改的字段。",
    parameters: obj({
      name: { type: "string" },
      title: { type: "string" },
      email: { type: "string" },
    }),
    risk: "write",
    summarize: (a) =>
      `修改个人资料${a.name ? `（称呼：${str(a.name)}）` : ""}`,
    run: async (a) => {
      const update = useApp.getState().updateSetting;
      if ("name" in a) await update("profile_name", str(a.name).trim());
      if ("title" in a) await update("profile_title", str(a.title).trim());
      if ("email" in a) await update("profile_email", str(a.email).trim());
      return { ok: true };
    },
  },
];
