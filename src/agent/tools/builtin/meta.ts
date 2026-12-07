import { api } from "../../../api";
import type { AskOption, PlanTodo, ToolSpec } from "../../types";
import { obj, str } from "./shared";

export const META_TOOLS: ToolSpec[] = [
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
];
