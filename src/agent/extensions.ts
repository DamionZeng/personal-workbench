import { api } from "../api";
import type { McpToolInfo, SkillRow } from "../types";
import type { ToolSpec } from "./types";

export interface AgentExtensions {
  tools: ToolSpec[];
  promptSuffix: string;
}

const CACHE_MS = 30_000;
const MAX_MCP_TOOLS = 80;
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

function findSkill(skills: SkillRow[], raw: string) {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  return (
    skills.find((s) => s.name.toLowerCase() === key) ??
    skills.find((s) => s.slug.toLowerCase() === key) ??
    skills.find((s) => s.name.toLowerCase().includes(key)) ??
    null
  );
}

function skillTools(skills: SkillRow[]): ToolSpec[] {
  if (skills.length === 0) return [];
  return [
    {
      name: "load_skill",
      description:
        "读取已启用技能的完整说明（SKILL.md）。当任务与技能描述匹配时，先调用本工具，再按说明执行。",
      parameters: obj(
        { name: { type: "string", description: "技能名称或 slug" } },
        ["name"],
      ),
      risk: "safe",
      summarize: (a) => `读取技能「${String(a.name ?? "")}」`,
      run: async (a) => {
        const skill = findSkill(skills, String(a.name ?? ""));
        if (!skill) throw new Error(`未找到技能：${String(a.name ?? "")}`);
        const detail = await api.skillGet(skill.id, true);
        return {
          name: detail.name,
          description: detail.description,
          body: clip(detail.body, 30_000),
          files: detail.files ?? [],
        };
      },
    },
    {
      name: "read_skill_file",
      description: "读取技能目录中的辅助文件（如 references、scripts、配置示例）。",
      parameters: obj(
        {
          skill: { type: "string", description: "技能名称或 slug" },
          path: { type: "string", description: "相对技能根目录的文件路径" },
        },
        ["skill", "path"],
      ),
      risk: "safe",
      summarize: (a) => `读取技能文件「${String(a.path ?? "")}」`,
      run: async (a) => {
        const skill = findSkill(skills, String(a.skill ?? ""));
        if (!skill) throw new Error(`未找到技能：${String(a.skill ?? "")}`);
        const text = await api.skillFileRead(skill.id, String(a.path ?? ""));
        return { path: String(a.path ?? ""), content: clip(text, 20_000) };
      },
    },
  ];
}

function buildSkillPrompt(skills: SkillRow[]) {
  if (skills.length === 0) return "";
  const lines = skills.slice(0, 30).map((s) => {
    const desc = (s.description || "").trim();
    return `- ${s.name}${desc ? `: ${clip(desc, 200)}` : ""}`;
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
    out.push({
      name,
      description: `[MCP:${server.name}] ${clip(desc || rawName, 300)}`,
      parameters: schema,
      risk: server.auto_approve ? "write" : "dangerous",
      summarize: () => `调用 ${server.name} · ${rawName}`,
      run: async (args) => {
        const result = await api.mcpCall(server.id, rawName, args ?? {});
        if (!result.ok) throw new Error(result.text || "MCP 工具执行失败");
        return { ok: true, text: result.text };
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
  const enabledServers = servers.filter((s) => s.enabled === 1);

  const used = new Set<string>();
  const tools: ToolSpec[] = [...skillTools(enabledSkills)];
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

  const promptParts = [buildSkillPrompt(enabledSkills), notes.join("\n")].filter(Boolean);
  const value: AgentExtensions = {
    tools,
    promptSuffix: promptParts.join("\n\n"),
  };
  cache = { at: now, value };
  return value;
}
