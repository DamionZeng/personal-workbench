import { api } from "../../../api";
import type { ToolSpec } from "../../types";
import { bump, obj, pick, slimNote, str, strList } from "./shared";

export const NOTE_TOOLS: ToolSpec[] = [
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
];
