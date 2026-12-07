import { api } from "../../../api";
import type { ToolSpec } from "../../types";

const readFile: ToolSpec = {
  name: "read_file",
  description:
    "读取本地文本文件内容（最多 200KB）。路径必须不是 AppData、系统目录或盘符根；结果过长会截断。",
  whenToUse: "用户要求查看、总结或分析某个本地文本文件（代码、Markdown、日志、配置）时。",
  whenNotToUse: "只需要查找文件位置时用 file_search；需要打开可见窗口时用 open_file。",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "文件的绝对路径" },
      max_bytes: {
        type: "number",
        description: "最多读取字节数，默认 200000，上限 200000",
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  risk: "safe",
  readOnly: true,
  resultBudget: 8_000,
  summarize: (a) => `读取文件 ${String(a.path ?? "")}`,
  run: async (a) => {
    const path = typeof a.path === "string" ? a.path : "";
    if (!path.trim()) throw new Error("缺少文件路径");
    const maxBytes = typeof a.max_bytes === "number" ? a.max_bytes : undefined;
    const res = await api.fileRead(path, maxBytes);
    return {
      ok: res.ok,
      path: res.path,
      content: res.content,
      size: res.size,
      bytes_read: res.bytes_read,
      truncated: res.truncated,
    };
  },
};

export const READ_FILE_TOOLS: ToolSpec[] = [readFile];
