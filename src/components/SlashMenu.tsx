import { useEffect, useState } from "react";
import { Server, Wand2 } from "lucide-react";
import { api } from "../api";
import { invalidateExtensions } from "../agent/extensions";

export interface SlashItem {
  id: string;
  rawId: string;
  kind: "skill" | "mcp";
  name: string;
  description: string;
  enabled: boolean;
  /** 选中后插入输入框的文本 */
  hint: string;
  /** 用于模糊匹配的附加文本 */
  keywords: string;
}

const CACHE_MS = 15_000;

let cache: { at: number; items: SlashItem[] } | null = null;

async function loadSlashItems(): Promise<SlashItem[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.items;
  const [skills, servers] = await Promise.all([
    api.skillList().catch(() => []),
    api.mcpServerList().catch(() => []),
  ]);
  const items: SlashItem[] = [];
  for (const s of skills) {
    items.push({
      id: `skill:${s.id}`,
      rawId: s.id,
      kind: "skill",
      name: s.name,
      description: (s.description || "").replace(/\s+/g, " ").trim(),
      enabled: s.enabled === 1,
      hint: `使用技能「${s.name}」：`,
      keywords: `${s.slug} ${s.source || ""}`,
    });
  }
  for (const s of servers) {
    items.push({
      id: `mcp:${s.id}`,
      rawId: s.id,
      kind: "mcp",
      name: s.name,
      description: (s.description || "").replace(/\s+/g, " ").trim() || `${s.tools?.length ?? 0} 个工具`,
      enabled: s.enabled === 1,
      hint: `使用 MCP「${s.name}」：`,
      keywords: "mcp",
    });
  }
  cache = { at: Date.now(), items };
  return items;
}

/** 选中未启用的条目时自动启用，保证选完即可用 */
export async function enableSlashItem(item: SlashItem) {
  if (item.enabled) return;
  if (item.kind === "skill") {
    await api.skillSetEnabled(item.rawId, true);
  } else {
    await api.mcpSetEnabled(item.rawId, true);
  }
  item.enabled = true;
  if (cache) {
    cache.items = cache.items.map((row) =>
      row.id === item.id ? { ...row, enabled: true } : row,
    );
  }
  invalidateExtensions();
}

/** 输入框出现 / 时加载已启用的技能与 MCP */
export function useSlashItems(active: boolean) {
  const [items, setItems] = useState<SlashItem[]>(cache?.items ?? []);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    loadSlashItems()
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active]);
  return items;
}

/** 检测光标前是否为 / 触发词，返回起始位置与查询内容 */
export function detectSlash(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  // 支持中文输入法产生的全角「／」，且允许紧跟在中文后（但不识别 http:// 这类链接）
  const match = /(^|[^\w:])([/／])([^\s/／]*)$/.exec(before);
  if (!match) return null;
  const query = match[3];
  return { start: before.length - query.length - 1, query };
}

function score(item: SlashItem, q: string) {
  if (!q) return 1;
  const name = item.name.toLowerCase();
  if (name === q) return 120;
  if (name.startsWith(q)) return 100;
  if (name.includes(q)) return 85;
  if (item.keywords.toLowerCase().includes(q)) return 70;
  if (item.description.toLowerCase().includes(q)) return 55;
  let pos = 0;
  for (const ch of name) {
    if (pos < q.length && ch === q[pos]) pos += 1;
  }
  return pos === q.length ? 40 : 0;
}

/** 模糊匹配并按相关度排序 */
export function rankSlashItems(items: SlashItem[], query: string, limit: number) {
  const q = query.trim().toLowerCase();
  return items
    .map((item) => ({ item, score: score(item, q) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
    .slice(0, limit)
    .map((row) => row.item);
}

interface SlashMenuProps {
  items: SlashItem[];
  index: number;
  compact?: boolean;
  emptyHint?: string;
  onPick: (item: SlashItem) => void;
  onHover: (index: number) => void;
}

export function SlashMenu({ items, index, compact, emptyHint, onPick, onHover }: SlashMenuProps) {
  if (items.length === 0) {
    if (!emptyHint) return null;
    return (
      <div className={`slash-menu${compact ? " compact" : ""}`}>
        <div className="slash-empty">{emptyHint}</div>
      </div>
    );
  }
  return (
    <div className={`slash-menu${compact ? " compact" : ""}`} role="listbox">
      {!compact && <div className="slash-menu-group">已安装技能与 MCP</div>}
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={i === index}
          className={`slash-item ${item.kind}${i === index ? " active" : ""}${item.enabled ? "" : " off"}`}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(item);
          }}
          onMouseEnter={() => onHover(i)}
        >
          {item.kind === "skill" ? (
            <Wand2 size={compact ? 12 : 14} />
          ) : (
            <Server size={compact ? 12 : 14} />
          )}
          <span className="slash-name">{item.name}</span>
          {!compact && (
            <>
              <span className="slash-desc">{item.description || "暂无说明"}</span>
              <span className="slash-tag">
                {item.enabled ? (item.kind === "skill" ? "技能" : "MCP") : "未启用"}
              </span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}
