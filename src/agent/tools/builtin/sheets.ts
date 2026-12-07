import { api } from "../../../api";
import type { ToolSpec } from "../../types";
import { bump, num, obj, str, strList } from "./shared";

export const SHEET_TOOLS: ToolSpec[] = [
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
];
