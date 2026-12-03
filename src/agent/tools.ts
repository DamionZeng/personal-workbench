import { api } from "../api";
import { useApp } from "../store";
import type { DataDomain } from "../store";
import type { Task } from "../types";
import type { AskOption, PlanTodo, ToolSpec } from "./types";

/** 写操作后只刷新受影响的数据域 */
const bump = (domain: DataDomain | DataDomain[]) => useApp.getState().bump(domain);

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
const pick = <T,>(args: Record<string, unknown>, key: string, current: T): T =>
  key in args ? (args[key] as T) : current;

/** 概览里的任务字段是精简版，这里用结构兼容的最小类型 */
type TaskLike = Pick<Task, "id" | "title" | "status" | "due_date" | "due_time" | "priority"> & {
  tags?: string[];
};

type NoteLike = {
  id: string;
  title: string;
  summary?: string;
  pinned?: number;
  updated_at: string;
  tags?: string[];
};

function slimTask(t: TaskLike) {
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

function slimNote(n: NoteLike) {
  return {
    id: n.id,
    title: n.title,
    summary: n.summary,
    pinned: n.pinned,
    updated_at: n.updated_at,
    tags: n.tags ?? [],
  };
}

export const TOOLS: ToolSpec[] = [
  {
    name: "ask_user",
    description:
      "向用户提出一个澄清问题并给出可选项。当你不确定用户指的是哪个对象、范围或执行方式时使用，一次只问一个问题。",
    whenToUse:
      "需求有歧义（例如“查一下 MCP 格式”可能指表里内容或本地文件）、缺少关键参数、或需要在多个方案间取舍时。",
    whenNotToUse: "信息已经足够、用户已明确指定对象或方式时；不要为了确认而确认。",
    parameters: obj(
      {
        question: { type: "string", description: "要问用户的问题，一句话" },
        options: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "选项文案，尽量简短" },
              description: { type: "string", description: "可选的补充说明" },
              value: { type: "string", description: "回传给模型的值，缺省用 label" },
            },
            required: ["label"],
          },
        },
        allow_multiple: { type: "boolean", description: "是否允许多选，默认否" },
        allow_custom: { type: "boolean", description: "是否允许用户自行输入，默认是" },
        context: { type: "string", description: "为什么需要询问，可省略" },
      },
      ["question", "options"],
    ),
    risk: "safe",
    readOnly: true,
    parallelSafe: false,
    summarize: (a) => `询问用户：${str(a.question).slice(0, 40)}`,
    run: async (a, ctx) => {
      if (!ctx) throw new Error("当前环境不支持询问用户");
      const mapped = (Array.isArray(a.options) ? a.options : []).map(
        (raw): AskOption | null => {
          const item = (raw ?? {}) as Record<string, unknown>;
          const label = str(item.label).trim();
          if (!label) return null;
          const value = str(item.value).trim() || label;
          const description = str(item.description).trim();
          return description ? { label, value, description } : { label, value };
        },
      );
      const options = mapped.filter((x): x is AskOption => x !== null);
      if (!options.length) throw new Error("ask_user 至少需要一个选项");
      const selected = await ctx.ask({
        question: str(a.question),
        options,
        allowMultiple: a.allow_multiple === true,
        allowCustom: a.allow_custom !== false,
        context: str(a.context) || undefined,
      });
      return {
        ok: true,
        summary: selected.length ? `用户选择：${selected.join("、")}` : "用户未选择",
        data: { selected },
      };
    },
  },
  {
    name: "plan_tasks",
    description:
      "为当前这一轮任务维护内部 Todo（不会写入用户的任务清单）。复杂任务开始前调用一次，之后可更新状态。",
    whenToUse: "任务需要 3 个以上步骤，或需要让用户看到执行计划时。",
    whenNotToUse: "简单查询不需要计划；不要用它创建用户可见的任务。",
    parameters: obj(
      {
        todos: {
          type: "array",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              status: { type: "string", enum: ["pending", "running", "done"] },
            },
            required: ["title"],
          },
        },
      },
      ["todos"],
    ),
    risk: "safe",
    readOnly: true,
    parallelSafe: false,
    summarize: (a) => `更新计划：${Array.isArray(a.todos) ? a.todos.length : 0} 项`,
    run: async (a, ctx) => {
      const raw = Array.isArray(a.todos) ? a.todos : [];
      const todos: PlanTodo[] = raw
        .map((item, i) => {
          const o = (item ?? {}) as Record<string, unknown>;
          const title = str(o.title).trim();
          if (!title) return null;
          const status =
            o.status === "running" || o.status === "done" ? o.status : "pending";
          return { id: `todo_${i + 1}`, title, status };
        })
        .filter((x): x is PlanTodo => !!x);
      ctx?.plan(todos);
      return {
        ok: true,
        summary: `已更新计划（${todos.filter((t) => t.status === "done").length}/${todos.length} 完成）`,
        data: { todos },
      };
    },
  },
  {
    name: "find_in_sheets",
    description:
      "在表格中一次查找内容：返回命中的表格、列名、命中行 id 与整行摘要。优先用它替代“搜索表格 + 读取整表”的组合。",
    whenToUse: "用户问表格里的格式、字段、某条记录或配置内容时。",
    whenNotToUse:
      "用户明确要找本地文件、安装目录或磁盘上的配置时；此时用 file_search。不要为了验证再读取整张表。",
    parameters: obj(
      {
        query: { type: "string", description: "要查找的关键词" },
        max_tables: { type: "number", description: "最多返回几个表格，默认 5" },
        max_rows: { type: "number", description: "每个表格最多返回几行，默认 8" },
      },
      ["query"],
    ),
    risk: "safe",
    readOnly: true,
    resultBudget: 8_000,
    summarize: (a) => `在表格中查找「${str(a.query)}」`,
    run: async (a) => {
      const query = str(a.query).trim();
      const lower = query.toLowerCase();
      const maxTables = Math.min(Math.max(num(a.max_tables, 5), 1), 10);
      const maxRows = Math.min(Math.max(num(a.max_rows, 8), 1), 20);
      const tables = await api.sheetSearch(query);
      const out: Record<string, unknown>[] = [];
      let totalHits = 0;
      for (const table of tables.slice(0, maxTables)) {
        const payload = await api.sheetGet(table.id);
        const columns = payload.table.columns.map((c) => c.name);
        const hits = payload.rows
          .filter((row) =>
            Object.values(row.cells ?? {}).some((v) =>
              String(v ?? "").toLowerCase().includes(lower),
            ),
          )
          .slice(0, maxRows)
          .map((row) => ({
            row_id: row.id,
            cells: row.cells,
            summary: columns
              .map((name, i) => {
                const key = payload.table.columns[i]?.key ?? name;
                const value = String(row.cells?.[key] ?? "").trim();
                return value ? `${name}=${value}` : "";
              })
              .filter(Boolean)
              .join(" | "),
          }));
        totalHits += hits.length;
        out.push({
          table_id: table.id,
          title: table.title,
          columns,
          hit_count: hits.length,
          rows: hits,
        });
      }
      return { query, table_count: tables.length, total_hits: totalHits, tables: out };
    },
  },
  {
    name: "file_search",
    description:
      "查找本地文件。scope 省略时只搜索工作台已索引的文件；提供 scope 时只在指定目录内按文件名匹配，禁止扫描盘符根、AppData、UserProfile。",
    whenToUse: "用户明确要求找本地文件、安装目录或磁盘上的文件时。",
    whenNotToUse: "只是查表格里的内容时；用 find_in_sheets，不要用本工具或 shell 扫盘。",
    parameters: obj(
      {
        pattern: { type: "string", description: "文件名关键词或通配符，如 mcp.json 或 *.json" },
        scope: { type: "string", description: "可选：要搜索的目录" },
        limit: { type: "number", description: "最多返回条数，默认 30" },
      },
      ["pattern"],
    ),
    risk: "safe",
    readOnly: true,
    resultBudget: 6_000,
    summarize: (a) => `查找文件「${str(a.pattern)}」`,
    run: async (a) => {
      const pattern = str(a.pattern).trim();
      const limit = Math.min(Math.max(num(a.limit, 30), 1), 100);
      const scope = str(a.scope).trim();
      if (!scope) {
        const list = await api.fileList(pattern);
        return {
          scope: "文件索引",
          pattern,
          count: list.length,
          files: list.slice(0, limit).map((f) => ({
            id: f.id,
            name: f.name,
            path: f.path,
            exists: f.exists,
          })),
        };
      }
      const result = await api.fileSearch(scope, pattern, limit);
      return result;
    },
  },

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
    name: "search_workspace",
    description: "全局搜索任务、备忘、表格、文件、到期项、剪贴板与标签（不包含保险库内容）。",
    parameters: obj({ query: { type: "string", description: "搜索关键词" } }, ["query"]),
    risk: "safe",
    summarize: (a) => `搜索「${str(a.query)}」`,
    run: async (a) => {
      const res = await api.search(str(a.query));
      // 保险库数据不在授权范围内，直接剔除
      return {
        tasks: res.tasks,
        notes: res.notes,
        expiry: res.expiry,
        clipboard: res.clipboard,
        tags: res.tags,
        sheets: res.sheets,
        files: res.files,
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
    description: "修改任务。只需传要改的字段：title / notes / due_date / due_time / priority / tags。",
    parameters: obj({
      id: { type: "string" },
      title: { type: "string" },
      notes: { type: "string" },
      due_date: { type: ["string", "null"] },
      due_time: { type: ["string", "null"] },
      priority: { type: "number" },
      tags: { type: "array", items: { type: "string" } },
    }, ["id"]),
    risk: "write",
    summarize: (a) => `修改任务 ${str(a.id)}`,
    run: async (a) => {
      const current = await api.taskGet(str(a.id));
      return api.taskUpdate(str(a.id), {
        title: str(pick(a, "title", current.title)),
        notes: str(pick(a, "notes", current.notes)),
        list_id: current.list_id,
        priority: num(pick(a, "priority", current.priority)),
        due_date: pick(a, "due_date", current.due_date),
        due_time: pick(a, "due_time", current.due_time),
        remind_offset: current.remind_offset,
        repeat_rule: current.repeat_rule,
        subtasks: current.subtasks,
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
    name: "list_notes",
    description: "查询备忘列表，可按关键词或视图（all / pinned / trash）过滤。",
    parameters: obj({
      view: { type: "string", enum: ["all", "pinned", "trash"] },
      q: { type: "string" },
    }),
    risk: "safe",
    summarize: (a) => `查询备忘${a.q ? `「${str(a.q)}」` : ""}`,
    run: async (a) => {
      const list = await api.noteList({ view: str(a.view, "all"), q: str(a.q) });
      return list.slice(0, 50).map(slimNote);
    },
  },
  {
    name: "get_note",
    description: "按 id 获取备忘全文。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "safe",
    summarize: (a) => `查看备忘 ${str(a.id)}`,
    run: async (a) => api.noteGet(str(a.id)),
  },
  {
    name: "create_note",
    description: "新建备忘，body 为正文，可附带标签。",
    parameters: obj(
      { body: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
      ["body"],
    ),
    risk: "write",
    summarize: () => "新建备忘",
    run: async (a) => {
      const body = str(a.body);
      const created = await api.noteCreate(body);
      const tags = strList(a.tags);
      if (tags.length) return api.noteUpdate(created.id, body, tags);
      return created;
    },
  },
  {
    name: "update_note",
    description: "修改备忘正文或标签；只传要改的字段。",
    parameters: obj({
      id: { type: "string" },
      body: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
    }, ["id"]),
    risk: "write",
    summarize: (a) => `修改备忘 ${str(a.id)}`,
    run: async (a) => {
      const current = await api.noteGet(str(a.id));
      const body = str(pick(a, "body", current.body));
      const tags = "tags" in a ? strList(a.tags) : current.tags;
      return api.noteUpdate(str(a.id), body, tags);
    },
  },
  {
    name: "delete_note",
    description: "删除备忘（进入回收站，可恢复）。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: (a) => `删除备忘 ${str(a.id)}`,
    run: async (a) => api.noteDelete(str(a.id)),
  },
  {
    name: "pin_note",
    description: "置顶或取消置顶一条备忘。",
    parameters: obj({ id: { type: "string" }, pinned: { type: "boolean" } }, ["id", "pinned"]),
    risk: "write",
    summarize: (a) => `${a.pinned ? "置顶" : "取消置顶"}备忘 ${str(a.id)}`,
    run: async (a) => {
      const res = await api.notePin(str(a.id), Boolean(a.pinned));
      bump("notes");
      return res;
    },
  },
  {
    name: "restore_note",
    description: "把回收站里的备忘恢复到正常列表。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "write",
    summarize: (a) => `恢复备忘 ${str(a.id)}`,
    run: async (a) => {
      const res = await api.noteRestore(str(a.id));
      bump("notes");
      return res;
    },
  },
  {
    name: "list_sheets",
    description: "列出所有表格（名称、行列数、标签）。",
    parameters: obj({}),
    risk: "safe",
    summarize: () => "列出表格",
    run: async () => {
      const list = await api.sheetList();
      return list.map((s) => ({
        id: s.id,
        title: s.title,
        row_count: s.row_count,
        columns: s.columns.map((c) => c.name),
        tags: s.tags ?? [],
      }));
    },
  },
  {
    name: "get_sheet",
    description: "读取表格内容与行数据，最多返回 200 行。",
    parameters: obj({ id: { type: "string" }, limit: { type: "number" } }, ["id"]),
    risk: "safe",
    summarize: (a) => `读取表格 ${str(a.id)}`,
    run: async (a) => {
      const payload = await api.sheetGet(str(a.id));
      const limit = Math.min(Math.max(num(a.limit, 100), 1), 200);
      return {
        table: payload.table,
        total_rows: payload.rows.length,
        rows: payload.rows.slice(0, limit).map((r) => ({ id: r.id, cells: r.cells })),
      };
    },
  },
  {
    name: "create_sheet",
    description: "新建空表格（只有标题）。",
    parameters: obj({ title: { type: "string" } }, ["title"]),
    risk: "write",
    summarize: (a) => `新建表格「${str(a.title)}」`,
    run: async (a) => api.sheetCreate(str(a.title)),
  },
  {
    name: "append_sheet_rows",
    description: "向表格追加行。rows 是对象数组，键可用列名或列 key，值统一按文本写入。",
    parameters: obj(
      {
        table_id: { type: "string" },
        rows: {
          type: "array",
          items: { type: "object", additionalProperties: { type: "string" } },
        },
      },
      ["table_id", "rows"],
    ),
    risk: "write",
    summarize: (a) => `向表格追加 ${Array.isArray(a.rows) ? a.rows.length : 0} 行`,
    run: async (a) => {
      const tableId = str(a.table_id);
      const payload = await api.sheetGet(tableId);
      const byName = new Map<string, string>();
      for (const c of payload.table.columns) {
        byName.set(c.key, c.key);
        byName.set(c.name, c.key);
      }
      const rows = Array.isArray(a.rows) ? (a.rows as Record<string, unknown>[]) : [];
      let added = 0;
      for (const input of rows) {
        const cells: Record<string, string> = {};
        for (const [k, v] of Object.entries(input ?? {})) {
          const key = byName.get(k);
          if (key) cells[key] = typeof v === "string" ? v : String(v ?? "");
        }
        if (Object.keys(cells).length === 0) continue;
        const row = await api.sheetRowAdd(tableId);
        await api.sheetRowUpdate(row.id, cells);
        added += 1;
      }
      return { ok: true, added };
    },
  },
  {
    name: "update_sheet",
    description: "修改表格标题或标签；只传要改的字段。",
    parameters: obj({
      id: { type: "string" },
      title: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
    }, ["id"]),
    risk: "write",
    summarize: (a) => `修改表格 ${str(a.id)}`,
    run: async (a) => {
      const payload: Record<string, unknown> = {};
      if ("title" in a) payload.title = str(a.title);
      if ("tags" in a) payload.tags = strList(a.tags);
      const res = await api.sheetUpdate(str(a.id), payload);
      bump("resources");
      return res;
    },
  },
  {
    name: "update_sheet_row",
    description: "修改表格某一行的单元格。cells 是对象，键可用列名或列 key，只传要改的列。",
    parameters: obj({
      row_id: { type: "string" },
      cells: { type: "object", additionalProperties: { type: "string" } },
    }, ["row_id", "cells"]),
    risk: "write",
    summarize: (a) => `修改表格行 ${str(a.row_id)}`,
    run: async (a) => {
      const cells = (a.cells && typeof a.cells === "object" ? a.cells : {}) as Record<string, string>;
      const res = await api.sheetRowUpdate(str(a.row_id), cells);
      bump("resources");
      return res;
    },
  },
  {
    name: "delete_sheet_row",
    description: "删除表格中的一行。",
    parameters: obj({ row_id: { type: "string" } }, ["row_id"]),
    risk: "dangerous",
    summarize: (a) => `删除表格行 ${str(a.row_id)}`,
    run: async (a) => {
      const res = await api.sheetRowDelete(str(a.row_id));
      bump("resources");
      return res;
    },
  },
  {
    name: "delete_sheet",
    description: "删除整个表格（可在资源页回收站恢复）。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: (a) => `删除表格 ${str(a.id)}`,
    run: async (a) => {
      const res = await api.sheetDelete(str(a.id));
      bump("resources");
      return res;
    },
  },
  {
    name: "search_sheets",
    description:
      "在表格内容中搜索，只返回匹配的表格列表。优先使用 find_in_sheets，它能一次返回命中行与列名。",
    parameters: obj({ query: { type: "string" } }, ["query"]),
    risk: "safe",
    readOnly: true,
    summarize: (a) => `搜索表格「${str(a.query)}」`,
    run: async (a) => api.sheetSearch(str(a.query)),
  },
  {
    name: "list_files",
    description: "列出文件索引（名称、路径、扩展名、是否存在、备注）。",
    parameters: obj({ q: { type: "string" } }),
    risk: "safe",
    summarize: (a) => `列出文件${a.q ? `「${str(a.q)}」` : ""}`,
    run: async (a) => {
      const list = await api.fileList(str(a.q) || undefined);
      return list.slice(0, 80).map((f) => ({
        id: f.id,
        name: f.name,
        path: f.path,
        ext: f.ext,
        exists: f.exists,
        notes: f.notes,
      }));
    },
  },
  {
    name: "add_file_refs",
    description: "把本地文件加入索引（只记录路径，不复制文件）。",
    parameters: obj(
      {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: { path: { type: "string" }, name: { type: "string" } },
            required: ["path"],
          },
        },
      },
      ["items"],
    ),
    risk: "write",
    summarize: (a) => `添加 ${Array.isArray(a.items) ? a.items.length : 0} 个文件引用`,
    run: async (a) => {
      const items = (Array.isArray(a.items) ? a.items : [])
        .map((x: Record<string, unknown>) => ({ path: str(x?.path), name: str(x?.name) || undefined }))
        .filter((x) => x.path);
      return api.fileAdd(items);
    },
  },
  {
    name: "open_file",
    description: "用系统默认程序打开已索引的文件。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "write",
    summarize: (a) => `打开文件 ${str(a.id)}`,
    run: async (a) => api.fileOpen(str(a.id)),
  },
  {
    name: "open_url",
    description: "用系统默认浏览器打开网址。",
    parameters: obj({ url: { type: "string" } }, ["url"]),
    risk: "write",
    summarize: (a) => `打开链接 ${str(a.url)}`,
    run: async (a) => api.computerOpenApp(str(a.url)),
  },
  {
    name: "open_folder",
    description: "在文件资源管理器中打开本地文件夹。",
    parameters: obj({ path: { type: "string" } }, ["path"]),
    risk: "write",
    summarize: (a) => `打开文件夹 ${str(a.path)}`,
    run: async (a) => api.openDir(str(a.path)),
  },
  {
    name: "delete_file",
    description: "删除文件索引（不会删除磁盘文件）。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: (a) => `删除文件索引 ${str(a.id)}`,
    run: async (a) => api.fileDelete(str(a.id)),
  },
  {
    name: "update_file",
    description: "修改文件索引的名称、备注或标签；只传要改的字段。",
    parameters: obj({
      id: { type: "string" },
      name: { type: "string" },
      notes: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
    }, ["id"]),
    risk: "write",
    summarize: (a) => `修改文件索引 ${str(a.id)}`,
    run: async (a) => {
      const payload: Record<string, unknown> = {};
      if ("name" in a) payload.name = str(a.name);
      if ("notes" in a) payload.notes = str(a.notes);
      if ("tags" in a) payload.tags = strList(a.tags);
      const res = await api.fileUpdate(str(a.id), payload);
      bump("resources");
      return res;
    },
  },
  {
    name: "list_processes",
    description: "列出当前有窗口的进程（进程名、PID、窗口标题），用于定位要操作的应用。",
    parameters: obj({}),
    risk: "safe",
    summarize: () => "查看运行中的窗口",
    run: async () => api.computerListProcesses(),
  },
  {
    name: "open_app",
    description: "启动本机应用（如 calc、notepad）或打开路径/网址。",
    parameters: obj({ target: { type: "string" } }, ["target"]),
    risk: "write",
    summarize: (a) => `启动 ${str(a.target)}`,
    run: async (a) => api.computerOpenApp(str(a.target)),
  },
  {
    name: "focus_window",
    description: "把指定标题的窗口切换到前台。",
    parameters: obj({ title: { type: "string" } }, ["title"]),
    risk: "write",
    summarize: (a) => `聚焦窗口「${str(a.title)}」`,
    run: async (a) => api.computerFocusWindow(str(a.title)),
  },
  {
    name: "screenshot",
    description: "截取主屏幕并保存为图片，返回文件路径。仅在用户明确要求时使用。",
    parameters: obj({}),
    risk: "dangerous",
    summarize: () => "截取屏幕",
    run: async () => api.computerScreenshot(),
  },
  {
    name: "run_shell",
    description:
      "在 PowerShell 中执行命令并返回输出。仅用于用户明确要求的命令；查找文件请用 file_search，查表格请用 find_in_sheets。禁止提权与破坏性命令，超时 30 秒。",
    whenToUse: "用户明确说“用命令行/PowerShell/执行命令”时。",
    whenNotToUse:
      "只是查表格、找文件、看任务或备忘时；有专用工具时不要用 shell。不要用 shell 递归扫描 AppData、UserProfile 或整个磁盘。",
    parameters: obj(
      { command: { type: "string" }, cwd: { type: "string" } },
      ["command"],
    ),
    risk: "dangerous",
    resultBudget: 6_000,
    summarize: (a) => `执行命令：${str(a.command).slice(0, 60)}`,
    run: async (a) => api.computerRunShell(str(a.command), str(a.cwd) || undefined),
  },
  // ---------- 提醒 ----------
  {
    name: "list_reminders",
    description: "列出已到期的提醒（任务、到期项），可按未读过滤；保险库提醒不会返回。",
    parameters: obj({
      unread: { type: "boolean", description: "只看未读提醒" },
      kind: { type: "string", enum: ["task", "expiry", "all"] },
    }),
    risk: "safe",
    summarize: (a) => `查看提醒${a.unread ? "（未读）" : ""}`,
    run: async (a) => {
      const list = await api.reminders({
        unread_only: a.unread === true,
        kind: str(a.kind, "all"),
      });
      return (list ?? [])
        .filter((r) => r.record_type !== "vault")
        .slice(0, 100)
        .map((r) => ({
          id: r.id,
          record_type: r.record_type,
          record_id: r.record_id,
          title: r.title,
          due_at: r.due_at,
          read: r.read,
        }));
    },
  },
  {
    name: "mark_reminder_read",
    description: "把一条提醒标记为已读。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "write",
    summarize: (a) => `标记提醒已读 ${str(a.id)}`,
    run: async (a) => {
      const res = await api.reminderRead(str(a.id));
      bump("reminders");
      return res;
    },
  },
  {
    name: "mark_all_reminders_read",
    description: "把所有提醒标记为已读。",
    parameters: obj({}),
    risk: "write",
    summarize: () => "全部提醒标记已读",
    run: async () => {
      const res = await api.reminderReadAll();
      bump("reminders");
      return res;
    },
  },
  {
    name: "delete_reminder",
    description: "删除一条提醒（不可恢复）。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: (a) => `删除提醒 ${str(a.id)}`,
    run: async (a) => {
      const res = await api.reminderDelete(str(a.id));
      bump("reminders");
      return res;
    },
  },

  // ---------- 剪贴板 ----------
  {
    name: "list_clipboard",
    description: "查看剪贴板历史（最多 100 条），可按关键词过滤。",
    parameters: obj({ q: { type: "string" } }),
    risk: "safe",
    summarize: (a) => `查看剪贴板${a.q ? `「${str(a.q)}」` : ""}`,
    run: async (a) => {
      const list = await api.clipboardList(str(a.q) || undefined);
      return list.slice(0, 100);
    },
  },
  {
    name: "pin_clipboard",
    description: "置顶或取消置顶一条剪贴板记录。",
    parameters: obj({ id: { type: "string" }, pinned: { type: "boolean" } }, ["id", "pinned"]),
    risk: "write",
    summarize: (a) => `${a.pinned ? "置顶" : "取消置顶"}剪贴板记录`,
    run: async (a) => {
      const res = await api.clipboardPin(str(a.id), Boolean(a.pinned));
      bump("clipboard");
      return res;
    },
  },
  {
    name: "copy_clipboard",
    description: "把一条剪贴板历史记录重新复制到系统剪贴板。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "write",
    summarize: () => "复制剪贴板记录",
    run: async (a) => api.clipboardCopy(str(a.id)),
  },
  {
    name: "delete_clipboard",
    description: "删除一条剪贴板记录。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: () => "删除剪贴板记录",
    run: async (a) => {
      const res = await api.clipboardDelete(str(a.id));
      bump("clipboard");
      return res;
    },
  },
  {
    name: "clear_clipboard",
    description: "清空全部剪贴板历史（含置顶项，不可恢复）。",
    parameters: obj({}),
    risk: "dangerous",
    summarize: () => "清空剪贴板历史",
    run: async () => {
      const res = await api.clipboardClear();
      bump("clipboard");
      return res;
    },
  },

  // ---------- 到期事项（不含保险库订阅） ----------
  {
    name: "list_expiry",
    description: "列出到期事项（不含保险库订阅），含剩余天数与分组。",
    parameters: obj({}),
    risk: "safe",
    summarize: () => "查看到期事项",
    run: async () => {
      const payload = await api.expiryList();
      return payload.open.map((x) => ({
        id: x.id,
        title: x.title,
        date: x.date,
        category: x.category,
        notes: x.notes,
        days: x.days,
        group: x.group,
        archived: x.archived,
        tags: x.tags,
      }));
    },
  },
  {
    name: "create_expiry",
    description: "新建到期事项。date 用 YYYY-MM-DD，category 如 证件 / 订阅 / 其他。",
    parameters: obj(
      {
        title: { type: "string" },
        date: { type: "string" },
        category: { type: "string" },
        notes: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
      },
      ["title", "date"],
    ),
    risk: "write",
    summarize: (a) => `新建到期事项「${str(a.title)}」`,
    run: async (a) => {
      const res = await api.expiryCreate({
        title: str(a.title),
        date: str(a.date),
        category: str(a.category, "其他"),
        notes: str(a.notes),
        tags: strList(a.tags),
      });
      bump("expiry");
      return res;
    },
  },
  {
    name: "update_expiry",
    description: "修改到期事项；只传要改的字段（title / date / category / notes / tags）。",
    parameters: obj({
      id: { type: "string" },
      title: { type: "string" },
      date: { type: "string" },
      category: { type: "string" },
      notes: { type: "string" },
      tags: { type: "array", items: { type: "string" } },
    }, ["id"]),
    risk: "write",
    summarize: (a) => `修改到期事项 ${str(a.id)}`,
    run: async (a) => {
      const payload = await api.expiryList();
      const cur = payload.open.find((x) => x.id === str(a.id));
      if (!cur) throw new Error("未找到该到期事项（保险库内容不可修改）");
      const res = await api.expiryUpdate(str(a.id), {
        title: str(pick(a, "title", cur.title)),
        date: str(pick(a, "date", cur.date)),
        category: str(pick(a, "category", cur.category)),
        notes: str(pick(a, "notes", cur.notes)),
        tags: "tags" in a ? strList(a.tags) : cur.tags,
      });
      bump("expiry");
      return res;
    },
  },
  {
    name: "delete_expiry",
    description: "删除到期事项（可在回收站恢复）。",
    parameters: obj({ id: { type: "string" } }, ["id"]),
    risk: "dangerous",
    summarize: (a) => `删除到期事项 ${str(a.id)}`,
    run: async (a) => {
      const payload = await api.expiryList();
      if (!payload.open.some((x) => x.id === str(a.id))) {
        throw new Error("未找到该到期事项（保险库内容不可删除）");
      }
      const res = await api.expiryDelete(str(a.id));
      bump("expiry");
      return res;
    },
  },

  // ---------- 清单与标签 ----------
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

  // ---------- 个人资料 ----------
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

export function findTool(name: string): ToolSpec | undefined {
  return TOOLS.find((t) => t.name === name);
}
