import { api } from "../../../api";
import type { ToolSpec } from "../../types";
import { bump, obj, pick, str, strList } from "./shared";

export const MISC_TOOLS: ToolSpec[] = [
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
];
