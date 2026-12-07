import { api } from "../../../api";
import type { ToolSpec } from "../../types";
import { obj, str } from "./shared";

export const SYSTEM_TOOLS: ToolSpec[] = [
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
];
