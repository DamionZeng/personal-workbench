export interface BuiltinSkill {
  slug: string;
  name: string;
  description: string;
  whenToUse: string;
  allowedTools?: string[];
  maxSteps?: number;
  body: string;
}

const SKILLS: BuiltinSkill[] = [
  {
    slug: "sheet-lookup",
    name: "表格查询",
    description: "在表格中查找指定内容并直接给出结果，不扩展到本地文件。",
    whenToUse: "用户要求在表格里查格式、字段、某条记录或配置内容时。",
    allowedTools: [
      "find_in_sheets",
      "list_sheets",
      "get_sheet",
      "search_sheets",
      "ask_user",
      "load_skill",
      "read_skill_file",
    ],
    maxSteps: 3,
    body: [
      "流程：",
      "1. 优先调用 find_in_sheets({ query })，它一次返回表格、命中行、列名与整行摘要。",
      "2. 结果为 0 条时，最多再调用一次 list_sheets 看表名，然后告诉用户没找到并询问是否换关键词。",
      "3. 命中后直接回答命中内容，不要为了“验证”去读取整个表格或搜索本地文件。",
      "4. 只有用户明确说“本地文件/磁盘/安装目录”时才使用文件相关工具。",
      "停止条件：拿到命中行的内容即停止，最多 3 次工具调用。",
    ].join("\n"),
  },
  {
    slug: "mcp-config",
    name: "MCP 配置提取",
    description: "从表格或备忘中提取 MCP 配置并解释字段含义。",
    whenToUse: "用户询问 MCP 的格式、配置示例、字段含义，而这些内容可能保存在工作台表格里时。",
    allowedTools: ["find_in_sheets", "get_sheet", "get_note", "search_workspace", "ask_user"],
    maxSteps: 4,
    body: [
      "流程：",
      "1. 用 find_in_sheets 或 search_workspace 定位包含 MCP 的记录。",
      "2. 把命中内容按 Claude/MCP 配置格式整理（command、args、env、url、headers 等）。",
      "3. 只回答表里实际存在的内容；表里没有就明确说没有，不要猜测，也不要扫描 AppData 找配置文件。",
    ].join("\n"),
  },
  {
    slug: "voice-capture",
    name: "语音记录",
    description: "把口述内容整理成任务或备忘，字段规范化后再写入。",
    whenToUse: "连续语音对话中用户口述待办、提醒或备忘时。",
    allowedTools: [
      "create_task",
      "create_note",
      "update_task",
      "update_note",
      "list_tasks",
      "get_overview",
      "ask_user",
    ],
    maxSteps: 4,
    body: [
      "字段规范：",
      "- 日期 YYYY-MM-DD，时间 HH:mm；相对时间（明天十点）要先换算成具体值。",
      "- 缺少关键信息（时间、对象）时调用 ask_user 给出 2~3 个选项，不要自行编造。",
      "- 写入成功后用一句话播报结果（数量 + 关键信息）。",
    ].join("\n"),
  },
  {
    slug: "daily-review",
    name: "每日回顾",
    description: "汇总今日任务、逾期事项、未读提醒与最近备忘。",
    whenToUse: "用户说“今天要做什么”“帮我梳理一下今天”时。",
    allowedTools: [
      "get_overview",
      "list_tasks",
      "list_reminders",
      "list_expiry",
      "list_notes",
      "ask_user",
    ],
    maxSteps: 4,
    body: [
      "流程：",
      "1. 调用 get_overview 获取统计、今日任务与未读提醒。",
      "2. 需要更细的到期事项时再调用 list_expiry。",
      "3. 按“优先处理 / 今天到期 / 可以稍后”三档输出，不要逐条罗列全部数据。",
    ].join("\n"),
  },
];

export const BUILTIN_SKILLS = SKILLS;

export function findBuiltinSkill(raw: string): BuiltinSkill | null {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  return (
    SKILLS.find((s) => s.slug === key) ??
    SKILLS.find((s) => s.name.toLowerCase() === key) ??
    SKILLS.find((s) => s.slug.includes(key) || s.name.includes(key)) ??
    null
  );
}

/** 技能描述常驻提示词；正文通过 load_skill 按需加载 */
export function builtinSkillPrompt(): string {
  if (SKILLS.length === 0) return "";
  const lines = SKILLS.map(
    (s) => `- ${s.slug}（${s.name}）: ${s.description} 何时使用：${s.whenToUse}`,
  );
  return [
    "内置技能（匹配时先调用 load_skill 读取正文，再按步骤执行）：",
    ...lines,
  ].join("\n");
}

export interface SkillFrontmatter {
  meta: Record<string, string>;
  allowedTools?: string[];
  maxSteps?: number;
  whenToUse?: string;
  body: string;
}

function splitList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const list = raw
    .replace(/^\[|\]$/g, "")
    .split(/[,，\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return list.length ? list : undefined;
}

/** 解析 SKILL.md 的 YAML frontmatter（只支持简单 key: value） */
export function parseSkillFrontmatter(body: string): SkillFrontmatter {
  const text = body ?? "";
  if (!text.startsWith("---")) {
    return { meta: {}, body: text };
  }
  const end = text.indexOf("\n---", 3);
  if (end < 0) return { meta: {}, body: text };
  const head = text.slice(3, end).trim();
  const rest = text.slice(end + 4).replace(/^\s*\n/, "");
  const meta: Record<string, string> = {};
  for (const line of head.split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!match) continue;
    meta[match[1].toLowerCase()] = match[2].trim().replace(/^["']|["']$/g, "");
  }
  const maxStepsRaw = meta["max_steps"];
  const maxSteps = maxStepsRaw ? Number(maxStepsRaw) : undefined;
  return {
    meta,
    body: rest,
    allowedTools: splitList(meta["allowed_tools"]),
    maxSteps: Number.isFinite(maxSteps) ? maxSteps : undefined,
    whenToUse: meta["when_to_use"],
  };
}
