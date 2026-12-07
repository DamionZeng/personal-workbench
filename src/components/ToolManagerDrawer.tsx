import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { useApp } from "../store";
import { BUILTIN_TOOLS } from "../agent/tools/builtin";
import {
  TOOL_CATEGORY_LABELS,
  TOOL_CATEGORY_ORDER,
  metaForTool,
  type ToolCategory,
} from "../agent/tools/builtin/tool-meta";
import {
  DISABLED_TOOLS_KEY,
  parseDisabledTools,
  resetBuiltinTools,
  setBuiltinToolEnabled,
} from "../agent/tools/preferences";
import { Modal, Switch } from "./Common";

const RISK_LABEL: Record<string, string> = {
  safe: "只读",
  write: "会修改数据",
  dangerous: "高风险",
};

export function ToolManagerDrawer({ onClose }: { onClose: () => void }) {
  const settings = useApp((s) => s.settings);
  const toast = useApp((s) => s.toast);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState("");

  const disabled = useMemo(
    () => parseDisabledTools(settings[DISABLED_TOOLS_KEY]),
    [settings],
  );

  const groups = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const map = new Map<ToolCategory, typeof BUILTIN_TOOLS>();
    for (const category of TOOL_CATEGORY_ORDER) map.set(category, []);
    for (const tool of BUILTIN_TOOLS) {
      const meta = metaForTool(tool);
      if (
        keyword &&
        !`${meta.title} ${meta.summary} ${tool.name}`.toLowerCase().includes(keyword)
      ) {
        continue;
      }
      const list = map.get(meta.category) ?? map.get("misc")!;
      list.push(tool);
    }
    return TOOL_CATEGORY_ORDER.map((category) => ({
      category,
      tools: map.get(category) ?? [],
    })).filter((g) => g.tools.length > 0);
  }, [query]);

  const enabledCount = BUILTIN_TOOLS.length - disabled.size;

  const toggle = async (name: string, enabled: boolean) => {
    setBusy(name);
    try {
      await setBuiltinToolEnabled(name, enabled);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy("");
    }
  };

  const reset = async () => {
    setBusy("__reset__");
    try {
      await resetBuiltinTools();
      toast("已全部启用", "success");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy("");
    }
  };

  return (
    <Modal
      title="工具管理"
      sub={`已启用 ${enabledCount} / ${BUILTIN_TOOLS.length} · 关闭后助手将不再看到该工具`}
      drawer
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={reset} disabled={busy === "__reset__"}>
            全部启用
          </button>
          <button className="btn primary" onClick={onClose}>
            完成
          </button>
        </>
      }
    >
      <div className="tool-manager">
        <div className="tool-manager-search">
          <Search size={14} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索工具名称或说明"
          />
        </div>

        {groups.length === 0 && <div className="tool-manager-empty">没有匹配的工具</div>}

        {groups.map((group) => (
          <div className="tool-manager-group" key={group.category}>
            <div className="tool-manager-cat">{TOOL_CATEGORY_LABELS[group.category]}</div>
            {group.tools.map((tool) => {
              const meta = metaForTool(tool);
              const on = !disabled.has(tool.name);
              return (
                <div className="tool-manager-row" key={tool.name}>
                  <div className="tool-manager-info">
                    <div className="tool-manager-title">
                      <span>{meta.title}</span>
                      <span className="tool-manager-name">{tool.name}</span>
                      {meta.core && <span className="tool-manager-core">核心</span>}
                    </div>
                    <div className="tool-manager-summary">{meta.summary}</div>
                  </div>
                  <span className={`tool-manager-risk ${tool.risk}`}>
                    {RISK_LABEL[tool.risk] ?? tool.risk}
                  </span>
                  <Switch
                    on={on}
                    disabled={meta.core || busy === tool.name}
                    onChange={(v) => toggle(tool.name, v)}
                  />
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </Modal>
  );
}
