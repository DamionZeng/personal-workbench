import type { ToolSpec } from "../../types";

export type ToolCategory =
  | "meta"
  | "datetime"
  | "tasks"
  | "notes"
  | "sheets"
  | "files"
  | "system"
  | "misc";

export interface BuiltinToolMeta {
  /** 中文短名，用于设置页 */
  title: string;
  /** 一句话中文解释 */
  summary: string;
  category: ToolCategory;
  /** 核心工具，设置页锁定不可关闭 */
  core?: boolean;
}

export const TOOL_CATEGORY_ORDER: ToolCategory[] = [
  "tasks",
  "notes",
  "sheets",
  "files",
  "system",
  "misc",
  "datetime",
  "meta",
];

export const TOOL_CATEGORY_LABELS: Record<ToolCategory, string> = {
  meta: "协作与搜索",
  datetime: "日期时间",
  tasks: "任务与清单",
  notes: "备忘",
  sheets: "表格",
  files: "文件",
  system: "系统与应用",
  misc: "提醒、到期与剪贴板",
};

const m = (
  title: string,
  summary: string,
  category: ToolCategory,
  core = false,
): BuiltinToolMeta => ({ title, summary, category, core });

export const BUILTIN_TOOL_META: Record<string, BuiltinToolMeta> = {
  // meta
  ask_user: m("询问用户", "需求有歧义时给出选项向用户确认。", "meta", true),
  plan_tasks: m("更新计划", "为多步任务维护内部待办计划。", "meta", true),
  search_workspace: m("全局搜索", "一次搜索任务、备忘、表格、文件和提醒。", "meta"),

  // datetime
  date_calc: m("日期计算", "计算日期、星期与时间范围，避免模型心算错误。", "datetime"),

  // tasks
  get_overview: m("工作台概览", "汇总今日任务、未读提醒和关键统计。", "tasks"),
  list_tasks: m("查询任务", "按视图、关键词或标签列出任务。", "tasks"),
  get_task: m("查看任务", "读取单条任务的完整内容与子任务。", "tasks"),
  create_task: m("新建任务", "创建一条任务，可设置日期、优先级和标签。", "tasks"),
  create_tasks: m("批量新建任务", "一次创建多条任务，适合连续多天计划。", "tasks"),
  update_task: m("修改任务", "修改单条任务的标题、日期、标签等字段。", "tasks"),
  update_tasks: m("批量修改任务", "按任务 id 批量修改状态、日期或标签。", "tasks"),
  aggregate_tasks: m("任务统计", "统计任务数量与分布，不返回原始列表。", "tasks"),
  toggle_task: m("完成/取消任务", "切换任务的完成状态。", "tasks"),
  delete_task: m("删除任务", "把任务移入回收站，可恢复。", "tasks"),
  restore_task: m("恢复任务", "从回收站恢复被删除的任务。", "tasks"),
  list_task_lists: m("查询清单", "列出所有任务清单。", "tasks"),
  create_task_list: m("新建清单", "创建一个任务清单。", "tasks"),
  rename_task_list: m("重命名清单", "修改任务清单名称。", "tasks"),
  delete_task_list: m("删除清单", "删除任务清单。", "tasks"),
  list_tags: m("查询标签", "列出所有标签。", "tasks"),
  rename_tag: m("重命名标签", "修改标签名称。", "tasks"),
  set_tag_color: m("设置标签颜色", "修改标签颜色。", "tasks"),
  delete_tag: m("删除标签", "删除标签。", "tasks"),
  get_profile: m("查看个人资料", "读取用户名、职位和邮箱。", "tasks"),
  update_profile: m("更新个人资料", "修改用户名、职位和邮箱。", "tasks"),

  // notes
  list_notes: m("查询备忘", "按关键词列出备忘。", "notes"),
  get_note: m("查看备忘", "读取单条备忘的完整内容。", "notes"),
  create_note: m("新建备忘", "创建一条备忘，可设置标签与置顶。", "notes"),
  update_note: m("修改备忘", "修改备忘的标题、内容或标签。", "notes"),
  delete_note: m("删除备忘", "把备忘移入回收站，可恢复。", "notes"),
  pin_note: m("置顶备忘", "置顶或取消置顶一条备忘。", "notes"),
  restore_note: m("恢复备忘", "从回收站恢复被删除的备忘。", "notes"),

  // sheets
  list_sheets: m("查询表格", "列出所有表格及其行列规模。", "sheets"),
  get_sheet: m("读取表格", "读取表格的列定义和全部行。", "sheets"),
  create_sheet: m("新建表格", "创建表格并定义列。", "sheets"),
  append_sheet_rows: m("追加表格行", "向表格末尾批量追加多行。", "sheets"),
  update_sheet: m("修改表格", "修改表格标题或列结构。", "sheets"),
  update_sheet_row: m("修改表格行", "修改表格中某一行的内容。", "sheets"),
  delete_sheet_row: m("删除表格行", "删除表格中的某一行。", "sheets"),
  delete_sheet: m("删除表格", "删除整张表格。", "sheets"),
  search_sheets: m("搜索表格", "搜索表格内容，返回匹配的表格列表。", "sheets"),
  find_in_sheets: m("查找表格内容", "一次查找并返回命中的表格、列名和行。", "sheets"),

  // files
  list_files: m("查询文件索引", "列出工作台已登记的文件。", "files"),
  add_file_refs: m("添加文件索引", "把本地文件登记到工作台。", "files"),
  open_file: m("打开文件", "用系统默认程序打开文件。", "files"),
  open_url: m("打开链接", "用默认浏览器打开网址。", "files"),
  open_folder: m("打开文件夹", "在资源管理器中打开文件夹。", "files"),
  delete_file: m("删除文件索引", "从文件索引中移除记录。", "files"),
  update_file: m("修改文件索引", "修改文件索引的名称或备注。", "files"),
  file_search: m("查找文件", "在允许的目录内按文件名查找文件。", "files"),
  read_file: m("读取文件", "在允许的目录内读取文本文件内容。", "files"),

  // system
  list_processes: m("查询进程", "列出当前运行的应用进程。", "system"),
  open_app: m("打开应用", "启动本机应用或程序。", "system"),
  focus_window: m("切换窗口", "把指定窗口切到前台。", "system"),
  screenshot: m("截取屏幕", "截取当前屏幕并保存图片。", "system"),
  run_shell: m("执行命令", "执行 PowerShell 命令，需用户确认。", "system"),

  // misc
  list_reminders: m("查询提醒", "列出系统提醒与未读状态。", "misc"),
  mark_reminder_read: m("标记提醒已读", "把一条提醒标记为已读。", "misc"),
  mark_all_reminders_read: m("全部标记已读", "把所有提醒标记为已读。", "misc"),
  delete_reminder: m("删除提醒", "删除一条提醒。", "misc"),
  list_clipboard: m("查询剪贴板", "列出最近的剪贴板历史。", "misc"),
  pin_clipboard: m("置顶剪贴板", "置顶或取消置顶一条剪贴板记录。", "misc"),
  copy_clipboard: m("复制剪贴板内容", "把历史记录重新复制到系统剪贴板。", "misc"),
  delete_clipboard: m("删除剪贴板记录", "删除一条剪贴板历史。", "misc"),
  clear_clipboard: m("清空剪贴板", "清空全部剪贴板历史。", "misc"),
  list_expiry: m("查询到期事项", "列出订阅、证件等到期事项。", "misc"),
  create_expiry: m("新建到期事项", "创建一条到期提醒。", "misc"),
  update_expiry: m("修改到期事项", "修改到期事项的日期与备注。", "misc"),
  delete_expiry: m("删除到期事项", "删除一条到期事项。", "misc"),
};

function firstSentence(text: string): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const idx = clean.search(/[。！？!?]/);
  return idx > 0 ? clean.slice(0, idx + 1) : clean;
}

export function metaForTool(tool: ToolSpec): BuiltinToolMeta {
  return (
    BUILTIN_TOOL_META[tool.name] ?? {
      title: tool.name,
      summary: firstSentence(tool.description) || "暂无说明。",
      category: "misc",
    }
  );
}
