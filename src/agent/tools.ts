import { api } from "../api";
import type { ToolSpec } from "./types";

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

function slimTask(t: any) {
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

function slimNote(n: any) {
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
    description: "全局搜索任务、备忘、表格、文件、保险库标题、到期项与标签。",
    parameters: obj({ query: { type: "string", description: "搜索关键词" } }, ["query"]),
    risk: "safe",
    summarize: (a) => `搜索「${str(a.query)}」`,
    run: async (a) => api.search(str(a.query)),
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
    description: "新建任务。只有 title 必填；日期用 YYYY-MM-DD，时间用 HH:mm。",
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
        .map((x: any) => ({ path: str(x?.path), name: str(x?.name) || undefined }))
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
    description: "在 PowerShell 中执行命令并返回输出。禁止提权与破坏性命令，超时 30 秒。",
    parameters: obj(
      { command: { type: "string" }, cwd: { type: "string" } },
      ["command"],
    ),
    risk: "dangerous",
    summarize: (a) => `执行命令：${str(a.command).slice(0, 60)}`,
    run: async (a) => api.computerRunShell(str(a.command), str(a.cwd) || undefined),
  },
];

export function findTool(name: string): ToolSpec | undefined {
  return TOOLS.find((t) => t.name === name);
}
