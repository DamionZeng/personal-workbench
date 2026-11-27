import { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ExternalLink,
  FilePlus2,
  FolderPlus,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { McpServerRow, SkillRow } from "../types";
import { invalidateExtensions } from "../agent/extensions";
import { Confirm, Modal, Switch } from "../components/Common";
import { Markdown } from "../components/Markdown";

type Tab = "skills" | "mcp";
type Pane = "installed" | "market";

interface McpDraft {
  id?: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  argsText: string;
  envText: string;
  url: string;
  headersText: string;
  auto_approve: boolean;
  connectAfter: boolean;
}

function msg(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

function openExternal(url: unknown) {
  const target = String(url ?? "");
  if (target.startsWith("http://") || target.startsWith("https://")) {
    openUrl(target).catch(() => undefined);
  }
}

function parsePairs(text: string) {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf("=");
    if (i <= 0) continue;
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}

function pairsText(map: Record<string, string>) {
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function argsText(args: string[]) {
  return args.join("\n");
}

function emptyDraft(): McpDraft {
  return {
    name: "",
    transport: "stdio",
    command: "",
    argsText: "",
    envText: "",
    url: "",
    headersText: "",
    auto_approve: false,
    connectAfter: true,
  };
}

function draftFromServer(s: McpServerRow): McpDraft {
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    command: s.command,
    argsText: argsText(s.args ?? []),
    envText: pairsText(s.env ?? {}),
    url: s.url,
    headersText: pairsText(s.headers ?? {}),
    auto_approve: s.auto_approve === 1,
    connectAfter: s.status === "ready",
  };
}

function draftFromMarket(item: any): McpDraft {
  const packages: any[] = Array.isArray(item?.packages) ? item.packages : [];
  const remotes: any[] = Array.isArray(item?.remotes) ? item.remotes : [];
  const remote = remotes[0] ?? null;
  const pkg =
    packages.find((p) => p?.runtimeHint) ??
    packages.find((p) => p?.registryType === "npm") ??
    packages[0] ??
    null;

  let command = "";
  let args: string[] = [];
  let envText = "";
  if (pkg) {
    const hint =
      pkg.runtimeHint ||
      (pkg.registryType === "npm"
        ? "npx"
        : pkg.registryType === "pypi"
          ? "uvx"
          : "docker");
    command = hint;
    const extra = (Array.isArray(pkg.runtimeArguments) ? pkg.runtimeArguments : [])
      .map((x: any) => String(x?.value ?? ""))
      .filter(Boolean);
    if (hint === "npx") args = ["-y", String(pkg.identifier ?? ""), ...extra];
    else if (hint === "uvx") args = [String(pkg.identifier ?? ""), ...extra];
    else if (hint === "docker")
      args = ["run", "-i", "--rm", String(pkg.identifier ?? ""), ...extra];
    else args = [String(pkg.identifier ?? ""), ...extra];
    args = args.filter((x) => x.trim().length > 0);
    envText = (Array.isArray(pkg.environmentVariables) ? pkg.environmentVariables : [])
      .map((e: any) => `${e?.name ?? ""}=${e?.default ?? ""}`)
      .filter((x: string) => !x.startsWith("="))
      .join("\n");
  }

  return {
    name: String(item?.title || item?.name || ""),
    transport: remote ? "http" : "stdio",
    command,
    argsText: argsText(args),
    envText,
    url: String(remote?.url ?? ""),
    headersText: "",
    auto_approve: false,
    connectAfter: true,
  };
}

const STATUS_LABEL: Record<string, string> = {
  ready: "已连接",
  connecting: "连接中",
  error: "连接失败",
  stopped: "未连接",
};

export function Plugins() {
  const toast = useApp((s) => s.toast);
  const settings = useApp((s) => s.settings);
  const updateSetting = useApp((s) => s.updateSetting);

  const [tab, setTab] = useState<Tab>("skills");
  const [pane, setPane] = useState<Pane>("installed");
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [servers, setServers] = useState<McpServerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [editor, setEditor] = useState<McpDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [openTools, setOpenTools] = useState<Record<string, boolean>>({});
  const [delServer, setDelServer] = useState<McpServerRow | null>(null);
  const [delSkill, setDelSkill] = useState<SkillRow | null>(null);

  const [skillDetail, setSkillDetail] = useState<SkillRow | null>(null);
  const [skillFile, setSkillFile] = useState<{ path: string; content: string } | null>(null);

  const [mcpInput, setMcpInput] = useState("");
  const [mcpResults, setMcpResults] = useState<any[]>([]);
  const [mcpCursor, setMcpCursor] = useState<string | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpSearched, setMcpSearched] = useState(false);

  const [skillInput, setSkillInput] = useState("");
  const [skillResults, setSkillResults] = useState<any[]>([]);
  const [skillOffset, setSkillOffset] = useState(0);
  const [skillTotal, setSkillTotal] = useState(0);
  const [skillLoading, setSkillLoading] = useState(false);
  const [skillSearched, setSkillSearched] = useState(false);
  const [installing, setInstalling] = useState("");

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tokenDraft, setTokenDraft] = useState("");

  const [manualOpen, setManualOpen] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  const [manualPath, setManualPath] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualDesc, setManualDesc] = useState("");
  const [manualBusy, setManualBusy] = useState(false);

  const enabledSkills = useMemo(() => skills.filter((s) => s.enabled === 1).length, [skills]);
  const enabledServers = useMemo(() => servers.filter((s) => s.enabled === 1).length, [servers]);

  const refreshAll = async () => {
    const [sk, sv] = await Promise.all([api.skillList(), api.mcpServerList()]);
    setSkills(sk);
    setServers(sv);
    invalidateExtensions();
  };

  useEffect(() => {
    refreshAll()
      .catch((e) => setError(msg(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!settingsOpen) return;
    setTokenDraft(settings.plugins_github_token ?? "");
  }, [settingsOpen, settings.plugins_github_token]);

  const searchMcp = async (q: string, cursor: string | null = null) => {
    setMcpLoading(true);
    setError("");
    try {
      const res = await api.marketMcpSearch(q, cursor);
      setMcpResults((prev) => (cursor ? [...prev, ...res.items] : res.items));
      setMcpCursor(res.nextCursor);
      setMcpInput(q);
      setMcpSearched(true);
    } catch (e) {
      setError(msg(e));
    } finally {
      setMcpLoading(false);
    }
  };

  const searchSkills = async (q: string, offset = 0) => {
    setSkillLoading(true);
    setError("");
    try {
      const res = await api.marketSkillSearch(q, 24, offset);
      setSkillResults((prev) => (offset > 0 ? [...prev, ...res.items] : res.items));
      setSkillTotal(Number(res.total ?? 0));
      setSkillOffset(offset + res.items.length);
      setSkillInput(q);
      setSkillSearched(true);
    } catch (e) {
      setError(msg(e));
    } finally {
      setSkillLoading(false);
    }
  };

  useEffect(() => {
    if (pane !== "market") return;
    if (tab === "mcp" && !mcpSearched && !mcpLoading) searchMcp("");
    if (tab === "skills" && !skillSearched && !skillLoading) searchSkills("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane, tab]);

  const saveMcp = async () => {
    if (!editor) return;
    if (!editor.name.trim()) {
      toast("请填写服务名称", "error");
      return;
    }
    setSaving(true);
    try {
      const existing = editor.id ? servers.find((s) => s.id === editor.id) : null;
      const enabled = editor.connectAfter ? true : existing ? existing.enabled === 1 : false;
      const saved = await api.mcpSave({
        id: editor.id,
        name: editor.name.trim(),
        transport: editor.transport,
        command: editor.command.trim(),
        args: editor.argsText
          .split("\n")
          .map((x) => x.trim())
          .filter(Boolean),
        env: parsePairs(editor.envText),
        url: editor.url.trim(),
        headers: parsePairs(editor.headersText),
        enabled,
        auto_approve: editor.auto_approve,
      });
      if (editor.connectAfter) {
        try {
          await api.mcpConnect(saved.id);
        } catch (e) {
          toast(`已保存，但连接失败：${msg(e)}`, "error");
        }
      }
      setEditor(null);
      await refreshAll();
    } catch (e) {
      toast(msg(e), "error");
    } finally {
      setSaving(false);
    }
  };

  const toggleServer = async (s: McpServerRow, on: boolean) => {
    try {
      await api.mcpSetEnabled(s.id, on);
      if (on) {
        try {
          await api.mcpConnect(s.id);
        } catch (e) {
          toast(`连接失败：${msg(e)}`, "error");
        }
      } else {
        await api.mcpDisconnect(s.id);
      }
      await refreshAll();
    } catch (e) {
      toast(msg(e), "error");
    }
  };

  const connectServer = async (s: McpServerRow) => {
    try {
      await api.mcpConnect(s.id);
      toast("已连接", "success");
    } catch (e) {
      toast(`连接失败：${msg(e)}`, "error");
    }
    await refreshAll().catch(() => undefined);
  };

  const disconnectServer = async (s: McpServerRow) => {
    try {
      await api.mcpDisconnect(s.id);
      await refreshAll();
    } catch (e) {
      toast(msg(e), "error");
    }
  };

  const removeServer = async () => {
    if (!delServer) return;
    try {
      await api.mcpDelete(delServer.id);
      toast("已删除", "info");
      await refreshAll();
    } catch (e) {
      toast(msg(e), "error");
    } finally {
      setDelServer(null);
    }
  };

  const toggleSkill = async (s: SkillRow, on: boolean) => {
    try {
      await api.skillSetEnabled(s.id, on);
      await refreshAll();
    } catch (e) {
      toast(msg(e), "error");
    }
  };

  const removeSkill = async () => {
    if (!delSkill) return;
    try {
      await api.skillDelete(delSkill.id);
      toast("已删除", "info");
      await refreshAll();
    } catch (e) {
      toast(msg(e), "error");
    } finally {
      setDelSkill(null);
    }
  };

  const openSkill = async (s: SkillRow) => {
    setSkillFile(null);
    try {
      const detail = await api.skillGet(s.id, true);
      setSkillDetail(detail);
    } catch (e) {
      toast(msg(e), "error");
    }
  };

  const loadSkillFile = async (path: string) => {
    if (!skillDetail) return;
    try {
      const content = await api.skillFileRead(skillDetail.id, path);
      setSkillFile({ path, content });
    } catch (e) {
      toast(msg(e), "error");
    }
  };

  const importLocal = async (mode: "folder" | "file") => {
    try {
      const picked = await open(
        mode === "folder"
          ? { directory: true, title: "选择技能文件夹" }
          : {
              multiple: false,
              title: "选择 SKILL.md",
              filters: [{ name: "Skill", extensions: ["md"] }],
            },
      );
      if (typeof picked !== "string" || !picked) return;
      const res = await api.skillInstallLocal(picked);
      toast(`已导入「${res.name}」`, "success");
      await refreshAll();
    } catch (e) {
      toast(msg(e), "error");
    }
  };

  const installSkill = async (item: any) => {
    const sourceUrl = String(item?.sourceUrl ?? "");
    if (!sourceUrl.includes("github.com")) {
      toast("暂只支持 GitHub 来源的技能", "error");
      return;
    }
    setInstalling(String(item?.slug ?? item?.id ?? ""));
    try {
      const res = await api.skillInstallGithub({
        sourceUrl,
        slug: String(item?.slug ?? ""),
        name: String(item?.name ?? ""),
        description: String(item?.description ?? ""),
      });
      toast(`已安装「${res.name}」`, "success");
      await refreshAll();
      setPane("installed");
      setTab("skills");
    } catch (e) {
      toast(`安装失败：${msg(e)}`, "error");
    } finally {
      setInstalling("");
    }
  };

  const saveToken = async () => {
    try {
      await updateSetting("plugins_github_token", tokenDraft.trim());
      toast("已保存", "success");
      setSettingsOpen(false);
    } catch (e) {
      toast(msg(e), "error");
    }
  };

  const installManual = async () => {
    if (!manualUrl.trim()) {
      toast("请填写 GitHub 地址", "error");
      return;
    }
    setManualBusy(true);
    try {
      const res = await api.skillInstallGithub({
        sourceUrl: manualUrl.trim(),
        slug: "",
        name: manualName.trim(),
        description: manualDesc.trim(),
        subpath: manualPath.trim() || null,
      });
      toast(`已安装「${res.name}」`, "success");
      setManualOpen(false);
      setManualUrl("");
      setManualPath("");
      setManualName("");
      setManualDesc("");
      await refreshAll();
      setTab("skills");
      setPane("installed");
    } catch (e) {
      toast(`安装失败：${msg(e)}`, "error");
    } finally {
      setManualBusy(false);
    }
  };

  const preview = editor
    ? editor.transport === "stdio"
      ? `${editor.command} ${editor.argsText
          .split("\n")
          .map((x) => x.trim())
          .filter(Boolean)
          .join(" ")}`.trim()
      : editor.url
    : "";

  const mcpTransports = (item: any) => {
    const out: string[] = [];
    if (Array.isArray(item?.remotes) && item.remotes.length) out.push("HTTP");
    if (Array.isArray(item?.packages) && item.packages.length) out.push("stdio");
    return out.length ? out.join(" / ") : "未知";
  };

  const renderSkillsInstalled = () => {
    if (skills.length === 0) {
      return (
        <div className="empty">
          <div className="big">技能</div>
          <div>还没有安装技能，去「市场」看看，或从本地导入。</div>
        </div>
      );
    }
    return (
      <div className="plugin-grid">
        {skills.map((s) => (
          <div className="plugin-card card" key={s.id}>
            <div className="plugin-card-head">
              <div className="plugin-title">
                <span>{s.name}</span>
                <span className="badge">{s.source === "local" ? "本地" : "GitHub"}</span>
              </div>
              <Switch on={s.enabled === 1} onChange={(v) => toggleSkill(s, v)} />
            </div>
            <div className="plugin-desc">{s.description || "（无描述）"}</div>
            <div className="plugin-meta">
              <span>{s.file_count} 个文件</span>
              <span>{s.slug}</span>
            </div>
            <div className="plugin-actions">
              <button className="btn sm" onClick={() => openSkill(s)}>
                查看
              </button>
              <button className="btn sm danger" onClick={() => setDelSkill(s)}>
                <Trash2 size={12} />
                删除
              </button>
            </div>
          </div>
        ))}
      </div>
    );
  };

  const renderMcpInstalled = () => {
    if (servers.length === 0) {
      return (
        <div className="empty">
          <div className="big">MCP</div>
          <div>还没有添加 MCP 服务，去「市场」选择，或手动添加。</div>
        </div>
      );
    }
    return (
      <div className="plugin-grid">
        {servers.map((s) => (
          <div className="plugin-card card" key={s.id}>
            <div className="plugin-card-head">
              <div className="plugin-title">
                <span className={`plugin-status ${s.status}`} title={s.error ?? s.status} />
                <span>{s.name}</span>
                <span className="badge">{s.transport === "stdio" ? "stdio" : "HTTP"}</span>
                {s.auto_approve === 1 && <span className="badge accent">自动放行</span>}
              </div>
              <Switch on={s.enabled === 1} onChange={(v) => toggleServer(s, v)} />
            </div>
            <div className="plugin-desc">
              {s.transport === "stdio"
                ? `${s.command} ${(s.args ?? []).join(" ")}`
                : s.url}
            </div>
            <div className="plugin-meta">
              <span>{(s.tools ?? []).length} 个工具</span>
              <span className={`badge ${s.status === "ready" ? "ok" : s.status === "error" ? "p0" : ""}`}>
                {STATUS_LABEL[s.status] ?? s.status}
              </span>
            </div>
            {s.error && <div className="plugin-error">{s.error}</div>}
            <div className="plugin-actions">
              {s.status === "ready" ? (
                <button className="btn sm" onClick={() => disconnectServer(s)}>
                  断开
                </button>
              ) : (
                <button className="btn sm" onClick={() => connectServer(s)}>
                  连接
                </button>
              )}
              <button className="btn sm" onClick={() => setEditor(draftFromServer(s))}>
                配置
              </button>
              <button
                className="btn sm"
                onClick={() => setOpenTools((prev) => ({ ...prev, [s.id]: !prev[s.id] }))}
              >
                工具
              </button>
              <button className="btn sm danger" onClick={() => setDelServer(s)}>
                <Trash2 size={12} />
                删除
              </button>
            </div>
            {openTools[s.id] && (
              <div className="plugin-tool-list">
                {(s.tools ?? []).length === 0 ? (
                  <div className="tiny muted">尚无缓存工具，连接后可查看</div>
                ) : (
                  (s.tools ?? []).map((t) => (
                    <div key={t.name} className="plugin-tool-item">
                      <span className="plugin-tool-name">{t.name}</span>
                      <span className="plugin-tool-desc">{t.description || ""}</span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  const renderMcpMarket = () => (
    <>
      <div className="plugins-market-bar">
        <div className="plugins-search">
          <Search size={14} />
          <input
            className="input"
            placeholder="搜索 MCP 服务，例如 filesystem、github"
            value={mcpInput}
            onChange={(e) => setMcpInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") searchMcp(mcpInput);
            }}
          />
        </div>
        <button className="btn sm" onClick={() => searchMcp(mcpInput)} disabled={mcpLoading}>
          <RefreshCw size={13} className={mcpLoading ? "tool-spin" : ""} />
          搜索
        </button>
        <button className="btn sm" onClick={() => setEditor(emptyDraft())}>
          <Plus size={13} />
          手动添加
        </button>
      </div>

      {mcpLoading && mcpResults.length === 0 && <div className="empty">正在搜索…</div>}
      {!mcpLoading && mcpSearched && mcpResults.length === 0 && (
        <div className="empty">没有找到相关 MCP 服务</div>
      )}
      <div className="plugin-grid">
        {mcpResults.map((item, i) => (
          <div className="plugin-card card" key={`${item?.name ?? i}-${item?.version ?? i}`}>
            <div className="plugin-title">
              <span>{item?.title || item?.name}</span>
            </div>
            <div className="plugin-meta">
              <span className="badge">{mcpTransports(item)}</span>
              <span>{item?.version || ""}</span>
            </div>
            <div className="plugin-desc">{item?.description || "（无描述）"}</div>
            <div className="plugin-actions">
              <button className="btn sm primary" onClick={() => setEditor(draftFromMarket(item))}>
                添加
              </button>
              {item?.repository?.url && (
                <button
                  className="btn sm ghost"
                  onClick={() => openExternal(item.repository.url)}
                >
                  <ExternalLink size={12} />
                  仓库
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {mcpCursor && (
        <div className="plugins-more">
          <button
            className="btn sm"
            onClick={() => searchMcp(mcpInput, mcpCursor)}
            disabled={mcpLoading}
          >
            加载更多
          </button>
        </div>
      )}
    </>
  );

  const renderSkillsMarket = () => (
    <>
      <div className="plugins-market-bar">
        <div className="plugins-search">
          <Search size={14} />
          <input
            className="input"
            placeholder="搜索技能，例如 pdf、写作、数据分析"
            value={skillInput}
            onChange={(e) => setSkillInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") searchSkills(skillInput);
            }}
          />
        </div>
        <button className="btn sm" onClick={() => searchSkills(skillInput)} disabled={skillLoading}>
          <RefreshCw size={13} className={skillLoading ? "tool-spin" : ""} />
          搜索
        </button>
        <button className="btn sm" onClick={() => importLocal("folder")}>
          <FolderPlus size={13} />
          导入文件夹
        </button>
        <button className="btn sm" onClick={() => importLocal("file")}>
          <FilePlus2 size={13} />
          导入 SKILL.md
        </button>
        <button className="btn sm" onClick={() => setManualOpen(true)}>
          <ExternalLink size={13} />
          从 GitHub 安装
        </button>
      </div>

      {skillLoading && skillResults.length === 0 && <div className="empty">正在搜索…</div>}
      {!skillLoading && skillSearched && skillResults.length === 0 && (
        <div className="empty">没有找到相关技能</div>
      )}
      <div className="plugin-grid">
        {skillResults.map((item, i) => {
          const key = String(item?.id ?? item?.slug ?? i);
          return (
            <div className="plugin-card card" key={key}>
              <div className="plugin-title">
                <span>{item?.name || item?.slug}</span>
              </div>
              <div className="plugin-meta">
                <span className="badge">{item?.author || "社区"}</span>
                {item?.category && <span>{item.category}</span>}
                {Number(item?.installs ?? 0) > 0 && <span>{item.installs} 次安装</span>}
              </div>
              <div className="plugin-desc">{item?.description || "（无描述）"}</div>
              <div className="plugin-actions">
                <button
                  className="btn sm primary"
                  onClick={() => installSkill(item)}
                  disabled={installing === String(item?.slug ?? item?.id ?? "")}
                >
                  {installing === String(item?.slug ?? item?.id ?? "") ? "安装中…" : "安装"}
                </button>
                {item?.sourceUrl && (
                  <button
                    className="btn sm ghost"
                    onClick={() => openExternal(item.sourceUrl)}
                  >
                    <ExternalLink size={12} />
                    来源
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {skillOffset < skillTotal && (
        <div className="plugins-more">
          <button
            className="btn sm"
            onClick={() => searchSkills(skillInput, skillOffset)}
            disabled={skillLoading}
          >
            加载更多（{skillOffset}/{skillTotal}）
          </button>
        </div>
      )}
    </>
  );

  return (
    <div className="page plugins-page">
      <div className="page-head">
        <div>
          <h1>插件</h1>
          <p>为助手扩展技能与 MCP 工具；默认在调用前询问，桌宠中危险操作会被拒绝</p>
        </div>
        <div className="spacer" />
        <button className="btn sm" onClick={() => setSettingsOpen(true)}>
          <Settings2 size={13} />
          市场设置
        </button>
      </div>

      <div className="plugins-toolbar">
        <div className="seg">
          <button
            className={tab === "skills" ? "on" : ""}
            onClick={() => {
              setTab("skills");
              setPane("installed");
            }}
          >
            技能
          </button>
          <button
            className={tab === "mcp" ? "on" : ""}
            onClick={() => {
              setTab("mcp");
              setPane("installed");
            }}
          >
            MCP
          </button>
        </div>
        <div className="seg">
          <button className={pane === "installed" ? "on" : ""} onClick={() => setPane("installed")}>
            已安装
          </button>
          <button className={pane === "market" ? "on" : ""} onClick={() => setPane("market")}>
            市场
          </button>
        </div>
        <div className="plugins-summary">
          技能 {enabledSkills}/{skills.length} 启用 · MCP {enabledServers}/{servers.length} 启用
        </div>
      </div>

      <div className="page-body">
        <div className="notice">
          第三方 MCP 服务与技能由社区提供，安装前请确认来源可信；MCP 工具默认每次调用前询问。
        </div>

        {error && (
          <div className="notice danger">
            <span>{error}</span>
            <a style={{ marginLeft: 8, cursor: "pointer" }} onClick={() => setError("")}>
              知道了
            </a>
          </div>
        )}

        {loading ? (
          <div className="empty">加载中…</div>
        ) : (
          <>
            {tab === "skills" && pane === "installed" && renderSkillsInstalled()}
            {tab === "skills" && pane === "market" && renderSkillsMarket()}
            {tab === "mcp" && pane === "installed" && renderMcpInstalled()}
            {tab === "mcp" && pane === "market" && renderMcpMarket()}
          </>
        )}
      </div>

      {editor && (
        <Modal
          title={editor.id ? "配置 MCP 服务" : "添加 MCP 服务"}
          sub="stdio 会在本机启动命令；HTTP 会访问远程地址"
          onClose={() => setEditor(null)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setEditor(null)}>
                取消
              </button>
              <button className="btn primary" onClick={saveMcp} disabled={saving}>
                {saving ? "保存中…" : "保存"}
              </button>
            </>
          }
        >
          <div className="plugin-form">
            <div className="field">
              <label>名称</label>
              <input
                className="input"
                value={editor.name}
                onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                placeholder="例如 filesystem"
              />
            </div>
            <div className="field">
              <label>传输方式</label>
              <div className="seg">
                <button
                  className={editor.transport === "stdio" ? "on" : ""}
                  onClick={() => setEditor({ ...editor, transport: "stdio" })}
                >
                  stdio 本地进程
                </button>
                <button
                  className={editor.transport === "http" ? "on" : ""}
                  onClick={() => setEditor({ ...editor, transport: "http" })}
                >
                  HTTP / HTTPS
                </button>
              </div>
            </div>

            {editor.transport === "stdio" ? (
              <>
                <div className="field">
                  <label>启动命令</label>
                  <input
                    className="input"
                    value={editor.command}
                    onChange={(e) => setEditor({ ...editor, command: e.target.value })}
                    placeholder="npx"
                  />
                </div>
                <div className="field">
                  <label>参数（每行一个）</label>
                  <textarea
                    className="textarea"
                    value={editor.argsText}
                    onChange={(e) => setEditor({ ...editor, argsText: e.target.value })}
                    placeholder={"-y\n@modelcontextprotocol/server-filesystem\nD:\\Documents"}
                  />
                </div>
                <div className="field">
                  <label>环境变量（KEY=VALUE，每行一个）</label>
                  <textarea
                    className="textarea"
                    value={editor.envText}
                    onChange={(e) => setEditor({ ...editor, envText: e.target.value })}
                    placeholder={"API_KEY=\nROOT="}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="field">
                  <label>远程地址</label>
                  <input
                    className="input"
                    value={editor.url}
                    onChange={(e) => setEditor({ ...editor, url: e.target.value })}
                    placeholder="https://example.com/mcp"
                  />
                </div>
                <div className="field">
                  <label>请求头（Header=Value，每行一个）</label>
                  <textarea
                    className="textarea"
                    value={editor.headersText}
                    onChange={(e) => setEditor({ ...editor, headersText: e.target.value })}
                    placeholder={"Authorization=Bearer ..."}
                  />
                </div>
              </>
            )}

            <div className="plugin-form-row">
              <Switch
                on={editor.auto_approve}
                onChange={(v) => setEditor({ ...editor, auto_approve: v })}
              />
              <div>
                <div>自动放行</div>
                <div className="tiny muted">开启后该服务的工具不再逐次询问，请只对可信服务开启</div>
              </div>
            </div>
            <div className="plugin-form-row">
              <Switch
                on={editor.connectAfter}
                onChange={(v) => setEditor({ ...editor, connectAfter: v })}
              />
              <div>
                <div>保存后立即连接</div>
                <div className="tiny muted">连接后会拉取工具列表并缓存</div>
              </div>
            </div>

            <div className="plugin-preview">
              <div className="tiny muted">将执行 / 访问</div>
              <code>{preview || "（尚未填写）"}</code>
            </div>
          </div>
        </Modal>
      )}

      {settingsOpen && (
        <Modal
          title="市场设置"
          sub="可选：GitHub Token 用于提高技能安装时的接口限额"
          onClose={() => setSettingsOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setSettingsOpen(false)}>
                取消
              </button>
              <button className="btn primary" onClick={saveToken}>
                保存
              </button>
            </>
          }
        >
          <div className="field">
            <label>GitHub Token</label>
            <input
              className="input"
              type="password"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              placeholder="ghp_...（可留空）"
            />
            <div className="tiny muted" style={{ marginTop: 6 }}>
              仅保存在本机数据库；未填写时使用匿名接口（每小时 60 次）。
            </div>
          </div>
        </Modal>
      )}

      {manualOpen && (
        <Modal
          title="从 GitHub 安装技能"
          sub="适用于市场条目安装失败，或仓库中同时包含多个 SKILL.md 的情况"
          onClose={() => setManualOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setManualOpen(false)}>
                取消
              </button>
              <button className="btn primary" onClick={installManual} disabled={manualBusy}>
                {manualBusy ? "安装中…" : "安装"}
              </button>
            </>
          }
        >
          <div className="field">
            <label>GitHub 地址</label>
            <input
              className="input"
              value={manualUrl}
              onChange={(e) => setManualUrl(e.target.value)}
              placeholder="https://github.com/owner/repo 或 .../tree/main/skills/xxx"
            />
          </div>
          <div className="field">
            <label>子路径（可选）</label>
            <input
              className="input"
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              placeholder="skills/my-skill"
            />
          </div>
          <div className="field">
            <label>展示名称（可选）</label>
            <input
              className="input"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="默认读取 SKILL.md 的 name"
            />
          </div>
          <div className="field">
            <label>描述（可选）</label>
            <input
              className="input"
              value={manualDesc}
              onChange={(e) => setManualDesc(e.target.value)}
              placeholder="默认读取 SKILL.md 的 description"
            />
          </div>
        </Modal>
      )}

      {skillDetail && (
        <Modal
          title={skillDetail.name}
          sub={skillDetail.description}
          onClose={() => {
            setSkillDetail(null);
            setSkillFile(null);
          }}
          wide
        >
          {(skillDetail.files ?? []).length > 0 && (
            <div className="plugin-skill-files">
              <button
                className={`btn sm ${skillFile ? "" : "primary"}`}
                onClick={() => setSkillFile(null)}
              >
                SKILL.md
              </button>
              {(skillDetail.files ?? [])
                .filter((p) => p.toLowerCase() !== "skill.md")
                .map((path) => (
                  <button
                    key={path}
                    className={`btn sm ${skillFile?.path === path ? "primary" : ""}`}
                    onClick={() => loadSkillFile(path)}
                  >
                    {path}
                  </button>
                ))}
            </div>
          )}
          <div className="plugin-skill-body">
            {skillFile ? (
              <pre className="plugin-file-view">{skillFile.content}</pre>
            ) : (
              <Markdown body={skillDetail.body} />
            )}
          </div>
        </Modal>
      )}

      {delServer && (
        <Confirm
          title="删除 MCP 服务"
          message={`确定删除「${delServer.name}」？会先断开连接，配置不可恢复。`}
          confirmText="删除"
          danger
          onConfirm={removeServer}
          onClose={() => setDelServer(null)}
        />
      )}

      {delSkill && (
        <Confirm
          title="删除技能"
          message={`确定删除「${delSkill.name}」及其全部文件？此操作不可恢复。`}
          confirmText="删除"
          danger
          onConfirm={removeSkill}
          onClose={() => setDelSkill(null)}
        />
      )}
    </div>
  );
}
