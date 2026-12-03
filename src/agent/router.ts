import { streamChat } from "./llm";
import type { AiModelConfig } from "../ai";
import type { TaskClass } from "./types";

const RULES: { cls: TaskClass; re: RegExp }[] = [
  {
    cls: "system_action",
    re: /(执行(命令|脚本)?|命令行|powershell|cmd\b|终端|打开(应用|程序|文件夹)|启动(应用|程序)|截图|截屏|进程)/i,
  },
  {
    cls: "research",
    re: /(找出所有|找出全部|汇总|对比|调研|研究|梳理|整理所有|全部.*(并|然后)|所有.*(并|然后))/,
  },
  {
    cls: "workspace_action",
    re: /(创建|新建|添加|追加|修改|更新|删除|移除|标记|完成|置顶|取消置顶|恢复|重命名|改名|设置|保存|写入|改成|安排|提醒我|帮我建)/,
  },
  {
    cls: "quick_lookup",
    re: /(查一下|查查|查询|查看|看看|是什么|哪些|哪一条|哪条|格式|内容|列出|有没有|多少|怎么用|怎么配|在哪)/,
  },
];

export interface RouteResult {
  taskClass: TaskClass;
  confidence: "high" | "low";
  /** 命中规则为关键词，否则为默认 / 模型分类 */
  source: "keyword" | "model" | "default";
}

export function routeByKeyword(text: string): RouteResult | null {
  const clean = text.trim();
  if (!clean) return null;
  for (const rule of RULES) {
    if (rule.re.test(clean)) {
      return { taskClass: rule.cls, confidence: "high", source: "keyword" };
    }
  }
  return null;
}

const CLASSIFY_SYSTEM = [
  "你是任务分类器。只输出以下英文类别之一，不要输出任何其他文字：",
  "quick_lookup（查询某个已知内容、格式、状态）",
  "workspace_action（创建、修改、删除工作台里的数据）",
  "research（多来源搜索、汇总、对比、调研）",
  "system_action（执行命令、打开应用、截图）",
].join("\n");

function parseClass(raw: string): TaskClass | null {
  const text = raw.toLowerCase();
  const order: TaskClass[] = [
    "quick_lookup",
    "workspace_action",
    "research",
    "system_action",
  ];
  return order.find((c) => text.includes(c)) ?? null;
}

/** 低置信度时用一次很短的分类调用；失败则回退默认任务类 */
export async function classifyWithModel(
  text: string,
  model: AiModelConfig,
  signal: AbortSignal,
): Promise<TaskClass | null> {
  try {
    const result = await streamChat({
      model,
      messages: [
        { role: "system", content: CLASSIFY_SYSTEM },
        { role: "user", content: text.slice(0, 400) },
      ],
      tools: [],
      signal,
      onDelta: () => undefined,
      maxTokens: 12,
      temperature: 0,
      toolChoice: "none",
    });
    return parseClass(result.content);
  } catch {
    return null;
  }
}

export async function routeTask(opts: {
  text: string;
  model?: AiModelConfig;
  signal?: AbortSignal;
  /** 关闭模型分类，只走确定性规则 */
  modelFallback?: boolean;
}): Promise<RouteResult> {
  const byKeyword = routeByKeyword(opts.text);
  if (byKeyword) return byKeyword;

  const allowModel = opts.modelFallback !== false;
  if (allowModel && opts.model && opts.signal && opts.text.trim().length >= 4) {
    const cls = await classifyWithModel(opts.text, opts.model, opts.signal);
    if (cls) return { taskClass: cls, confidence: "low", source: "model" };
  }
  return { taskClass: "workspace_action", confidence: "low", source: "default" };
}
