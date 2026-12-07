import type { ToolSpec } from "../../types";
import { META_TOOLS } from "./meta";
import { TASK_TOOLS } from "./tasks";
import { NOTE_TOOLS } from "./notes";
import { SHEET_TOOLS } from "./sheets";
import { FILE_TOOLS } from "./files";
import { SYSTEM_TOOLS } from "./system";
import { MISC_TOOLS } from "./misc";
import { DATETIME_TOOLS } from "./datetime";
import { TASK_BATCH_TOOLS } from "./task-batch";
import { READ_FILE_TOOLS } from "./read-file";

export const BUILTIN_TOOLS: ToolSpec[] = [
  ...META_TOOLS,
  ...DATETIME_TOOLS,
  ...TASK_TOOLS,
  ...TASK_BATCH_TOOLS,
  ...NOTE_TOOLS,
  ...SHEET_TOOLS,
  ...FILE_TOOLS,
  ...READ_FILE_TOOLS,
  ...SYSTEM_TOOLS,
  ...MISC_TOOLS,
];
export const BUILTIN_TOOL_MAP = new Map(BUILTIN_TOOLS.map((t) => [t.name, t]));
