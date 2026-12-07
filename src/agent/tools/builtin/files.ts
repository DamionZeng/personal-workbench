import { api } from "../../../api";
import type { ToolSpec } from "../../types";
import { bump, num, obj, str, strList } from "./shared";

export const FILE_TOOLS: ToolSpec[] = [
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
];
