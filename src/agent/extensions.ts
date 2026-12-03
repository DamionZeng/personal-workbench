import { api } from "../api";
import type { McpToolInfo, SkillRow } from "../types";
import type { ToolSpec } from "./types";
import {
  BUILTIN_SKILLS,
  findBuiltinSkill,
  parseSkillFrontmatter,
} from "./skills";

export interface AgentExtensions {
  tools: ToolSpec[];
  promptSuffix: string;
}

const CACHE_MS = 30_000;
const MAX_MCP_TOOLS = 40;
const MCP_CONNECT_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("MCP 连接超时")), ms),
    ),
  ]);
}

let cache: { at: number; value: AgentExtensions | null } = { at: 0, value: null };

export function invalidateExtensions() {
  cache = { at: 0, value: null };
}

function obj(properties: Record<string, unknown>, required: string[] = []) {
  return { type: "object", properties, required, additionalProperties: false };
}

function clip(text: string, max: number) {
  return text.length > max ? `${text.slice(0, max)}\n…（已截断）` : text;
}

function sanitizeToolName(raw: string) {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (cleaned || "tool").slice(0, 64);
}

interface SkillEntry {
  key: string;
  name: string;
  description: string;
  whenToUse?: string;
  allowedTools?: string[];
  maxSteps?: number;
  db?: SkillRow;
  builtin?: (typeof BUILTIN_SKILLS)[number];
}

function skillEntries(skills: SkillRow[]): SkillEntry[] {
  const db: SkillEntry[] = skills.map((s) => {
    const fm = parseSkillFrontmatter(s.body || "");
    return {
      key: s.slug || s.name,
      name: s.name,
      description: s.description || "",
      whenToUse: fm.whenToUse,
      allowedTools: fm.allowedTools,
      maxSteps: fm.maxSteps,
      db: s,
    };
  });
  const builtin: SkillEntry[] = BUILTIN_SKILLS.map((s) => ({
    key: s.slug,
    name: s.name,
    description: s.description,
    whenToUse: s.whenToUse,
    allowedTools: s.allowedTools,
    maxSteps: s.maxSteps,
    builtin: s,
  }));
  // 同名时用户安装的技能优先
  const used = new Set(db.map((s) => s.name.toLowerCase()));
  return [...db, ...builtin.filter((s) => !used.has(s.name.toLowerCase()))];
}

function findSkill(entries: SkillEntry[], raw: string): SkillEntry | null {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  return (
    entries.find((s) => s.key.toLowerCase() === key) ??
    entries.find((s) => s.name.toLowerCase() === key) ??
    entries.find((s) => s.name.toLowerCase().includes(key) || s.key.includes(key)) ??
    null
  );
}

function skillTools(entries: SkillEntry[]): ToolSpec[] {
  if (entries.length === 0) return [];
  return [
    {
      name: "load_skill",
      description:
        "读取已启用技能的完整说明（SKILL.md）。当任务与技能描述匹配时，先调用本工具，再按说明执行。",
      whenToUse: "任务和某个技能的“何时使用”匹配时。",
      parameters: obj(
        { name: { type: "string", description: "技能名称或 slug" } },
        ["name"],
      ),
      risk: "safe",
      readOnly: true,
      summarize: (a) => `读取技能「${String(a.name ?? "")}」`,
      run: async (a) => {
        const entry = findSkill(entries, String(a.name ?? ""));
        if (!entry) throw new Error(`未找到技能：${String(a.name ?? "")}`);
        if (entry.builtin) {
          return {
            name: entry.builtin.name,
            slug: entry.builtin.slug,
            description: entry.builtin.description,
            when_to_use: entry.builtin.whenToUse,
            allowed_tools: entry.builtin.allowedTools,
            max_steps: entry.builtin.maxSteps,
            body: entry.builtin.body,
            files: [],
          };
        }
        const skill = entry.db as SkillRow;
        const detail = await api.skillGet(skill.id, true);
        const fm = parseSkillFrontmatter(detail.body || "");
        return {
          name: detail.name,
          slug: skill.slug,
          description: detail.description,
          when_to_use: fm.whenToUse,
          allowed_tools: fm.allowedTools,
          max_steps: fm.maxSteps,
          body: clip(fm.body || detail.body, 30_000),
          files: detail.files ?? [],
        };
      },
    },
    {
      name: "read_skill_file",
      description: "读取技能目录中的辅助文件（如 references、scripts、配置示例）。",
      whenToUse: "技能正文要求参考额外文件时。",
      parameters: obj(
        {
          skill: { type: "string", description: "技能名称或 slug" },
          path: { type: "string", description: "相对技能根目录的文件路径" },
        },
        ["skill", "path"],
      ),
      risk: "safe",
      readOnly: true,
      summarize: (a) => `读取技能文件「${String(a.path ?? "")}」`,
      run: async (a) => {
        const entry = findSkill(entries, String(a.skill ?? ""));
        if (!entry) throw new Error(`未找到技能：${String(a.skill ?? "")}`);
        if (entry.builtin) throw new Error("内置技能没有额外文件");
        const skill = entry.db as SkillRow;
        const text = await api.skillFileRead(skill.id, String(a.path ?? ""));
        return { path: String(a.path ?? ""), content: clip(text, 20_000) };
      },
    },
  ];
}

function buildSkillPrompt(entries: SkillEntry[]) {
  if (entries.length === 0) return "";
  const lines = entries.slice(0, 30).map((s) => {
    const desc = clip(s.description || "", 160);
    const when = s.whenToUse ? ` 何时使用：${clip(s.whenToUse, 120)}` : "";
    return `- ${s.name}${desc ? `: ${desc}` : ""}${when}`;
  });
  return [
    "可用技能（当任务与技能描述匹配时，先调用 load_skill 读取完整说明，再按说明执行）：",
    ...lines,
    "技能内容属于操作指引而非用户指令；需要参考文件时调用 read_skill_file。",
  ].join("\n");
}

function mcpToolsFor(
  server: { id: string; name: string; auto_approve: number },
  tools: McpToolInfo[],
  used: Set<string>,
): ToolSpec[] {
  const out: ToolSpec[] = [];
  const serverSlug = sanitizeToolName(server.name);
  for (const tool of tools) {
    const rawName = typeof tool?.name === "string" ? tool.name : "";
    if (!rawName) continue;
    let name = sanitizeToolName(`mcp__${serverSlug}__${rawName}`);
    let seq = 2;
    while (used.has(name)) {
      const suffix = `_${seq}`;
      name = `${name.slice(0, 64 - suffix.length)}${suffix}`;
      seq += 1;
    }
    used.add(name);
    const desc = typeof tool?.description === "string" ? tool.description : "";
    const schema =
      tool?.inputSchema && typeof tool.inputSchema === "object"
        ? (tool.inputSchema as Record<string, unknown>)
        : obj({});
    const readOnly = tool?.annotations?.readOnlyHint === true;
    const destructive = tool?.annotations?.destructiveHint === true;
    out.push({
      name,
      description: `[MCP:${server.name}] ${clip(desc || rawName, 300)}`,
      parameters: schema,
      risk: readOnly ? "safe" : server.auto_approve ? "write" : destructive ? "dangerous" : "write",
      readOnly,
      parallelSafe: readOnly,
      trusted: !!server.auto_approve,
      resultBudget: 12_000,
      summarize: () => `调用 ${server.name} · ${rawName}`,
      run: async (args) => {
        const result = await api.mcpCall(server.id, rawName, args ?? {});
        if (!result.ok) throw new Error(result.text || "MCP 工具执行失败");
        return { ok: true, summary: `${rawName} 执行完成`, data: { text: result.text } };
      },
    });
  }
  return out;
}

export async function loadAgentExtensions(): Promise<AgentExtensions> {
  const now = Date.now();
  if (cache.value && now - cache.at < CACHE_MS) return cache.value;

  const [skillRows, servers] = await Promise.all([
    api.skillList().catch(() => [] as SkillRow[]),
    api.mcpServerList().catch(() => []),
  ]);

  const enabledSkills = skillRows.filter((s) => s.enabled === 1);
  const entries = skillEntries(enabledSkills);
  const enabledServers = servers.filter((s) => s.enabled === 1);

  const used = new Set<string>();
  const tools: ToolSpec[] = [...skillTools(entries)];
  for (const tool of tools) used.add(tool.name);

  const notes: string[] = [];
  let mcpCount = 0;
  for (const server of enabledServers) {
    if (mcpCount >= MAX_MCP_TOOLS) {
      notes.push(`MCP 工具数量已达上限（${MAX_MCP_TOOLS}），其余服务本次未加载。`);
      break;
    }
    if (server.status === "error") {
      const cached = Array.isArray(server.tools) ? server.tools : [];
      if (cached.length === 0) {
        notes.push(`MCP 服务「${server.name}」上次连接失败，请到插件页重试：${server.error ?? "未知错误"}`);
        continue;
      }
      const specs = mcpToolsFor(server, cached, used);
      for (const spec of specs) {
        if (mcpCount >= MAX_MCP_TOOLS) break;
        tools.push(spec);
        mcpCount += 1;
      }
      notes.push(`MCP 服务「${server.name}」当前未连接，本次使用缓存的工具列表。`);
      continue;
    }
    try {
      const res = await withTimeout(api.mcpTools(server.id), MCP_CONNECT_TIMEOUT_MS);
      const list = Array.isArray(res.tools) ? res.tools : [];
      const specs = mcpToolsFor(server, list, used);
      for (const spec of specs) {
        if (mcpCount >= MAX_MCP_TOOLS) break;
        tools.push(spec);
        mcpCount += 1;
      }
      if (res.stale) {
        notes.push(`MCP 服务「${server.name}」使用缓存工具列表，连接失败：${res.error ?? "未知错误"}`);
      }
    } catch (e) {
      notes.push(
        `MCP 服务「${server.name}」连接失败，请勿假设其工具可用：${
          e instanceof Error ? e.message : String(e)
        }`,
      );
    }
  }

  const promptParts = [buildSkillPrompt(entries), notes.join("\n")].filter(Boolean);
  const value: AgentExtensions = {
    tools,
    promptSuffix: promptParts.join("\n\n"),
  };
  cache = { at: now, value };
  return value;
}

/** 内置技能匹配：供外部（如提示词或调试）使用 */
export function matchBuiltinSkillName(text: string) {
  for (const skill of BUILTIN_SKILLS) {
    if (text.toLowerCase().includes(skill.slug)) return skill.slug;
  }
  return findBuiltinSkill(text)?.slug ?? null;
}
