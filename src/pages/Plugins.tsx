import { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Download,
  ExternalLink,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import { resolveAiModel } from "../ai";
import { useApp } from "../store";
import type {
  MarketMcpItem,
  MarketSkillItem,
  McpServerRow,
  SkillInstallResult,
  SkillRow,
} from "../types";
import { invalidateExtensions } from "../agent/extensions";
import { Confirm, Modal, Switch } from "../components/Common";
import { Markdown } from "../components/Markdown";
import { McpEditor } from "./plugins/McpEditor";
import {
  draftFromMarket,
  draftFromServer,
  emptyDraft,
  fileUrl,
  fmtCount,
  msg,
  openExternal,
  parsePairs,
  STATUS_LABEL,
  type McpDraft,
  type Pane,
  type Tab,
} from "./plugins/model";

export function Plugins() {
  const toast = useApp((s) => s.toast);
  const settings = useApp((s) => s.settings);
  const updateSetting = useApp((s) => s.updateSetting);
  const openPluginInChat = useApp((s) => s.openPluginInChat);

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
  const [mcpResults, setMcpResults] = useState<MarketMcpItem[]>([]);
  const [mcpCursor, setMcpCursor] = useState<string | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpSearched, setMcpSearched] = useState(false);

  const [skillInput, setSkillInput] = useState("");
  const [skillResults, setSkillResults] = useState<MarketSkillItem[]>([]);
  const [skillOffset, setSkillOffset] = useState(0);
  const [skillTotal, setSkillTotal] = useState(0);
  const [skillLoading, setSkillLoading] = useState(false);
  const [skillSearched, setSkillSearched] = useState(false);
  const [installing, setInstalling] = useState("");
  const [skillCategory, setSkillCategory] = useState("");
  const [skillCategoryOptions, setSkillCategoryOptions] = useState<
    { id: string; name: string }[]
  >([]);
  const [translated, setTranslated] = useState<Record<string, string>>({});
  const [translating, setTranslating] = useState<Record<string, boolean>>({});

  const [mcpView, setMcpView] = useState<MarketMcpItem | null>(null);
  const [mcpViewLoading, setMcpViewLoading] = useState(false);
  const [mcpLocal, setMcpLocal] = useState<McpServerRow | null>(null);
  const [skillView, setSkillView] = useState<{
    item: MarketSkillItem;
    body: string;
    loading: boolean;
    error: string;
    installed?: boolean;
    installedId?: string;
  } | null>(null);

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

  const visibleSkills = useMemo(
    () =>
      [...skillResults].sort(
        (a, b) => Number(b?.installs ?? 0) - Number(a?.installs ?? 0),
      ),
    [skillResults],
  );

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

  useEffect(() => {
    if (tab !== "skills" || pane !== "market") return;
    if (skillCategoryOptions.length > 0) return;
    api
      .skillCategories()
      .then((rows) => setSkillCategoryOptions(Array.isArray(rows) ? rows : []))
      .catch(() => undefined);
  }, [tab, pane, skillCategoryOptions.length]);

  const searchMcp = async (q: string, cursor: string | null = null) => {
    setMcpLoading(true);
    setError("");
    try {
      const res = await api.marketMcpSearch(q, cursor);
      setMcpResults((prev) => (cursor ? [...prev, ...res.items] : res.items));
      setMcpCursor(res.nextCursor);
      setMcpInput(q);
      setMcpSearched(true);
      if (!cursor && res.source === "registry") {
        toast("MCP 目录服务暂不可用，已切换到官方 Registry（英文说明可点「翻译中文」）", "info");
      } else if (!cursor && res.warming) {
        toast("正在后台同步全部 MCP 目录（约 1 分钟），稍后再次搜索可看到更多", "info");
      }
    } catch (e) {
      setError(msg(e));
    } finally {
      setMcpLoading(false);
    }
  };

  const searchSkills = async (q: string, offset = 0, category = skillCategory) => {
    setSkillLoading(true);
    setError("");
    try {
      const res = await api.marketSkillSearch(q, 24, offset, category);
      setSkillResults((prev) => (offset > 0 ? [...prev, ...res.items] : res.items));
      setSkillCategory(category);
      setSkillTotal(Number(res.total ?? 0));
      setSkillOffset(offset + res.items.length);
      setSkillInput(q);
      setSkillSearched(true);
      if (res.warning) toast(res.warning, "info");
    } catch (e) {
      setError(msg(e));
    } finally {
      setSkillLoading(false);
    }
  };

  const hasChinese = (text: string) => /[\u4e00-\u9fa5]/.test(text);

  const cacheKeyFor = (text: string) => {
    let h = 0;
    for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) | 0;
    return `pw.tr.${h}`;
  };

  const translateText = async (text: string) => {
    const cacheKey = cacheKeyFor(text);
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) return cached;
    } catch {
      /* ignore */
    }
    const { current } = resolveAiModel(settings);
    if (!current || !current.base || !current.model || !current.key) {
      throw new Error("请先在设置中配置可用模型后再翻译");
    }
    const base = current.base.trim().replace(/\/+$/, "");
    const body = JSON.stringify({
      model: current.model,
      temperature: 0.2,
      stream: false,
      messages: [
        {
          role: "system",
          content:
            "你是翻译助手。把用户提供的英文说明翻译成简洁准确的中文，只输出译文，不要解释或加前缀。",
        },
        { role: "user", content: text },
      ],
    });
    let content = "";
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${current.key}`,
        },
        body,
      });
      const data = await res.json().catch(() => null);
      content = String(data?.choices?.[0]?.message?.content ?? "").trim();
    } catch {
      const proxied = await api.llmChat(`${base}/chat/completions`, current.key, body);
      if (!proxied.ok) throw new Error(`翻译失败（${proxied.status}）`);
      const data = JSON.parse(proxied.body || "{}");
      content = String(data?.choices?.[0]?.message?.content ?? "").trim();
    }
    if (!content) throw new Error("翻译结果为空");
    try {
      localStorage.setItem(cacheKey, content);
    } catch {
      /* ignore */
    }
    return content;
  };

  const translateItem = async (key: string, text: string) => {
    if (!text.trim()) return;
    setTranslating((prev) => ({ ...prev, [key]: true }));
    try {
      const zh = await translateText(text);
      setTranslated((prev) => ({ ...prev, [key]: zh }));
    } catch (e) {
      toast(msg(e), "error");
    } finally {
      setTranslating((prev) => ({ ...prev, [key]: false }));
    }
  };

  const mcpCardKey = (item: MarketMcpItem) => String(item?.id ?? item?.name ?? "");

  const mcpDescription = (item: MarketMcpItem) => {
    const key = mcpCardKey(item);
    return translated[key] || String(item?.description ?? "");
  };

  const skillCardKey = (item: MarketSkillItem) =>
    String(item?.marketId ?? item?.id ?? item?.slug ?? "");

  const skillDescription = (item: MarketSkillItem) => {
    const key = skillCardKey(item);
    return translated[key] || String(item?.description ?? "");
  };

  /** 市场条目对应的已安装技能 */
  const installedSkillFor = (item: MarketSkillItem): SkillRow | null => {
    const marketId = String(item?.marketId ?? "").trim();
    const slug = String(item?.slug ?? "").trim();
    const sourceUrl = String(item?.sourceUrl ?? "").trim();
    return (
      skills.find(
        (s) =>
          (marketId && s.market_id === marketId) ||
          (slug && s.slug === slug) ||
          (sourceUrl && s.source_url === sourceUrl),
      ) ?? null
    );
  };

  /** 市场条目对应的已安装 MCP（按名称匹配） */
  const installedMcpFor = (item: MarketMcpItem): McpServerRow | null => {
    const names = [item?.title, item?.name]
      .map((x) => String(x ?? "").trim().toLowerCase())
      .filter(Boolean);
    if (names.length === 0) return null;
    return servers.find((s) => names.includes(s.name.trim().toLowerCase())) ?? null;
  };

  /** 点「使用」：未启用则先启用，然后跳到助手新对话并预选该插件 */
  const usePluginNow = async (
    kind: "skill" | "mcp",
    rawId: string,
    name: string,
    enabled: boolean,
  ) => {
    try {
      if (!enabled) {
        if (kind === "skill") await api.skillSetEnabled(rawId, true);
        else await api.mcpSetEnabled(rawId, true);
        invalidateExtensions();
        refreshAll().catch(() => undefined);
      }
      if (kind === "mcp") api.mcpConnect(rawId).catch(() => undefined);
      openPluginInChat(kind, rawId, name);
    } catch (e) {
      toast(`启用失败：${msg(e)}`, "error");
    }
  };

  useEffect(() => {
    if (pane !== "market") return;
    if (tab === "mcp" && !mcpSearched && !mcpLoading) searchMcp("");
    if (tab === "skills" && !skillSearched && !skillLoading) searchSkills("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pane, tab]);

  const saveMcp = async (draft: McpDraft) => {
    if (!draft.name.trim()) {
      toast("请填写服务名称", "error");
      return;
    }
    setSaving(true);
    try {
      const existing = draft.id ? servers.find((s) => s.id === draft.id) : null;
      const enabled = draft.connectAfter ? true : existing ? existing.enabled === 1 : false;
      const saved = await api.mcpSave({
        id: draft.id,
        name: draft.name.trim(),
        transport: draft.transport,
        command: draft.command.trim(),
        args: draft.argsText
          .split("\n")
          .map((x) => x.trim())
          .filter(Boolean),
        env: parsePairs(draft.envText),
        url: draft.url.trim(),
        headers: parsePairs(draft.headersText),
        enabled,
        auto_approve: draft.auto_approve,
        description: draft.description ?? "",
        logoUrl: draft.logoUrl ?? "",
      });
      if (draft.connectAfter) {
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

  const openMcpView = async (item: MarketMcpItem) => {
    setMcpView({ ...item });
    const id = String(item?.id ?? "");
    const hasConfig = Array.isArray(item?.serverConfig) && item.serverConfig.length > 0;
    if (!id || item?.source !== "modelscope" || hasConfig) return;
    setMcpViewLoading(true);
    try {
      const detail = await api.mcpMarketDetail(id);
      setMcpView((prev) => ({ ...(prev ?? {}), ...detail }));
    } catch {
      /* 保留列表里的基础信息 */
    } finally {
      setMcpViewLoading(false);
    }
  };

  const openSkillView = async (item: MarketSkillItem) => {
    const id = String(item?.marketId ?? item?.id ?? "");
    if (!id || item?.source !== "modelscope") {
      setSkillView({ item, body: "", loading: false, error: "" });
      return;
    }
    setSkillView({ item, body: "", loading: true, error: "" });
    try {
      const res = await api.skillMarketPreview(id);
      setSkillView({
        item: { ...item, logoUrl: res?.logoUrl || item?.logoUrl || "" },
        body: String(res?.readme ?? ""),
        loading: false,
        error: "",
      });
    } catch (e) {
      setSkillView({ item, body: "", loading: false, error: msg(e) });
    }
  };

  const openInstalledSkillView = async (s: SkillRow) => {
    setSkillView({
      item: {
        name: s.name,
        description: s.description,
        author: s.source === "local" ? "本地" : s.source === "github" ? "GitHub" : "已安装",
        logoUrl: s.icon ?? "",
        installs: 0,
        category: "",
        sourceUrl: "",
        source: s.source,
      },
      body: "",
      loading: true,
      error: "",
      installed: true,
      installedId: s.id,
    });
    try {
      const detail = await api.skillGet(s.id, false);
      setSkillView((prev) =>
        prev ? { ...prev, body: String(detail?.body ?? ""), loading: false } : prev,
      );
    } catch (e) {
      setSkillView((prev) =>
        prev ? { ...prev, loading: false, error: msg(e) } : prev,
      );
    }
  };

  const addMcpFromMarket = async (item: MarketMcpItem) => {
    const id = String(item?.id ?? "");
    const hasConfig =
      Array.isArray(item?.serverConfig) && item.serverConfig.length > 0;
    if (hasConfig || item?.source !== "modelscope" || !id) {
      setEditor(draftFromMarket(item));
      return;
    }
    try {
      const detail = await api.mcpMarketDetail(id);
      setEditor(draftFromMarket({ ...item, ...detail }));
    } catch (e) {
      toast(`获取服务配置失败，可手动填写：${msg(e)}`, "error");
      setEditor(draftFromMarket(item));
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

  const installSkill = async (item: MarketSkillItem) => {
    const key = String(item?.slug ?? item?.id ?? "");
    setInstalling(key);
    try {
      let res: SkillInstallResult;
      if (item?.source === "modelscope") {
        res = await api.skillInstallModelscope({
          id: String(item?.marketId ?? item?.id ?? ""),
          slug: String(item?.slug ?? ""),
          name: String(item?.name ?? ""),
          description: String(item?.description ?? ""),
          logoUrl: String(item?.logoUrl ?? ""),
        });
      } else {
        const sourceUrl = String(item?.sourceUrl ?? "");
        if (!sourceUrl.includes("github.com")) {
          toast("暂不支持该来源的技能", "error");
          return;
        }
        res = await api.skillInstallGithub({
          sourceUrl,
          slug: String(item?.slug ?? ""),
          name: String(item?.name ?? ""),
          description: String(item?.description ?? ""),
        });
      }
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


  const mcpTransports = (item: MarketMcpItem) => {
    const cfg = Array.isArray(item?.serverConfig) ? item.serverConfig[0] : null;
    if (cfg) {
      const t = String(cfg.transport ?? "");
      if (t.includes("http")) return "HTTP";
      if (t) return t === "stdio" ? "stdio" : t.toUpperCase();
    }
    const out: string[] = [];
    if (Array.isArray(item?.remotes) && item.remotes.length) out.push("HTTP");
    if (Array.isArray(item?.packages) && item.packages.length) out.push("stdio");
    return out.length ? out.join(" / ") : "未知";
  };

  const mcpViewInstalled = mcpView ? installedMcpFor(mcpView) : null;
  const skillViewInstalled = skillView
    ? skillView.installedId
      ? skills.find((s) => s.id === skillView.installedId) ?? null
      : installedSkillFor(skillView.item)
    : null;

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
          <div
            className="plugin-card card"
            key={s.id}
            onClick={() => openInstalledSkillView(s)}
          >
            <div className="plugin-card-head">
              <div className="plugin-title">
                {s.icon && (
                  <img
                    src={fileUrl(s.icon)}
                    alt=""
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 6,
                      objectFit: "cover",
                      flexShrink: 0,
                    }}
                  />
                )}
                <span>{s.name}</span>
                {s.source === "local" ? (
                  <span className="badge">本地</span>
                ) : s.source === "github" || s.source === "market" ? (
                  <span className="badge">GitHub</span>
                ) : null}
              </div>
              <span onClick={(e) => e.stopPropagation()}>
                <Switch on={s.enabled === 1} onChange={(v) => toggleSkill(s, v)} />
              </span>
            </div>
            <div className="plugin-desc">{s.description || "（无描述）"}</div>
            <div className="plugin-meta">
              <span>{s.file_count} 个文件</span>
              <span>{s.slug}</span>
            </div>
            <div className="plugin-actions" onClick={(e) => e.stopPropagation()}>
              <button
                className="btn sm primary"
                onClick={() => usePluginNow("skill", s.id, s.name, s.enabled === 1)}
              >
                使用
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
          <div
            className="plugin-card card"
            key={s.id}
            onClick={() => setMcpLocal(s)}
          >
            <div className="plugin-card-head">
              <div className="plugin-title">
                <span className={`plugin-status ${s.status}`} title={s.error ?? s.status} />
                {s.icon && (
                  <img
                    src={fileUrl(s.icon)}
                    alt=""
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 6,
                      objectFit: "cover",
                      flexShrink: 0,
                    }}
                  />
                )}
                <span>{s.name}</span>
                <span className="badge">{s.transport === "stdio" ? "stdio" : "HTTP"}</span>
                {s.auto_approve === 1 && <span className="badge accent">自动放行</span>}
              </div>
              <span onClick={(e) => e.stopPropagation()}>
                <Switch on={s.enabled === 1} onChange={(v) => toggleServer(s, v)} />
              </span>
            </div>
            <div className="plugin-desc">
              {s.description ||
                (s.transport === "stdio"
                  ? `${s.command} ${(s.args ?? []).join(" ")}`
                  : s.url)}
            </div>
            <div className="plugin-meta">
              <span>{(s.tools ?? []).length} 个工具</span>
              <span className={`badge ${s.status === "ready" ? "ok" : s.status === "error" ? "p0" : ""}`}>
                {STATUS_LABEL[s.status] ?? s.status}
              </span>
            </div>
            {s.error && <div className="plugin-error">{s.error}</div>}
            <div className="plugin-actions" onClick={(e) => e.stopPropagation()}>
              <button
                className="btn sm primary"
                onClick={() => usePluginNow("mcp", s.id, s.name, s.enabled === 1)}
              >
                使用
              </button>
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

      {mcpLoading && mcpResults.length === 0 && (
        <div className="empty">正在加载 MCP 目录（首次同步约需十几秒）…</div>
      )}
      {!mcpLoading && mcpSearched && mcpResults.length === 0 && (
        <div className="empty">没有找到相关 MCP 服务</div>
      )}
      <div className="plugin-grid">
        {mcpResults.map((item, i) => {
          const key = mcpCardKey(item) || String(i);
          const desc = mcpDescription(item);
          const needT = Boolean(desc) && !hasChinese(desc);
          const installedRow = installedMcpFor(item);
          return (
            <div
              className="plugin-card card"
              key={`${key}-${i}`}
              style={{ cursor: "pointer" }}
              onClick={() => openMcpView(item)}
            >
              <div className="plugin-title">
                {item?.logoUrl && (
                  <img
                    src={String(item.logoUrl)}
                    alt=""
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 6,
                      objectFit: "cover",
                      flexShrink: 0,
                    }}
                  />
                )}
                <span>{item?.title || item?.name}</span>
                {item?.source !== "modelscope" && <span className="badge">官方</span>}
              </div>
              <div className="plugin-meta">
                <span className="badge">{mcpTransports(item)}</span>
                {item?.version && <span>{item.version}</span>}
                {Number(item?.downloads ?? 0) > 0 ? (
                  <span>下载量 {fmtCount(item.downloads)}</span>
                ) : (
                  Number(item?.views ?? 0) > 0 && <span>热度 {fmtCount(item.views)}</span>
                )}
              </div>
              <div className="plugin-desc">{desc || "（无描述）"}</div>
              <div className="plugin-actions">
                {installedRow ? (
                  <button
                    className="btn sm primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      usePluginNow(
                        "mcp",
                        installedRow.id,
                        installedRow.name,
                        installedRow.enabled === 1,
                      );
                    }}
                  >
                    使用
                  </button>
                ) : (
                  <button
                    className="btn sm primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      addMcpFromMarket(item);
                    }}
                  >
                    添加
                  </button>
                )}
                {needT && (
                  <button
                    className="btn sm ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      translateItem(key, desc);
                    }}
                    disabled={translating[key]}
                  >
                    {translating[key] ? "翻译中…" : "翻译中文"}
                  </button>
                )}
                {item?.repository?.url && (
                  <button
                    className="btn sm ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      openExternal(item.repository?.url);
                    }}
                  >
                    <ExternalLink size={12} />
                    仓库
                  </button>
                )}
              </div>
            </div>
          );
        })}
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
      </div>

      {skillCategoryOptions.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, margin: "10px 0" }}>
          <button
            className={`btn sm ${skillCategory === "" ? "primary" : ""}`}
            onClick={() => searchSkills(skillInput, 0, "")}
          >
            全部
          </button>
          {skillCategoryOptions.map((c) => (
            <button
              key={c.id}
              className={`btn sm ${skillCategory === c.id ? "primary" : ""}`}
              onClick={() => searchSkills(skillInput, 0, c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      {skillLoading && skillResults.length === 0 && <div className="empty">正在搜索…</div>}
      {!skillLoading && skillSearched && visibleSkills.length === 0 && (
        <div className="empty">没有找到相关技能</div>
      )}
      <div className="plugin-grid">
        {visibleSkills.map((item, i) => {
          const key = String(item?.id ?? item?.slug ?? i);
          const installingKey = String(item?.slug ?? item?.id ?? "");
          const desc = skillDescription(item);
          const needT = Boolean(desc) && !hasChinese(desc);
          const installedRow = installedSkillFor(item);
          return (
            <div
              className="plugin-card card"
              key={key}
              style={{ cursor: "pointer" }}
              onClick={() => openSkillView(item)}
            >
              <div className="plugin-title">
                {item?.logoUrl && (
                  <img
                    src={String(item.logoUrl)}
                    alt=""
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 6,
                      objectFit: "cover",
                      flexShrink: 0,
                    }}
                  />
                )}
                <span>{item?.name || item?.slug}</span>
                {item?.source !== "modelscope" && <span className="badge">GitHub</span>}
              </div>
              <div className="plugin-meta">
                <span className="badge">{item?.author || "社区"}</span>
                {item?.category && <span>{item.category}</span>}
                {Number(item?.installs ?? 0) > 0 && (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                    <Download size={12} />
                    {fmtCount(item.installs)}
                  </span>
                )}
              </div>
              <div className="plugin-desc">{desc || "（无描述）"}</div>
              <div className="plugin-actions">
                {installedRow ? (
                  <button
                    className="btn sm primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      usePluginNow(
                        "skill",
                        installedRow.id,
                        installedRow.name,
                        installedRow.enabled === 1,
                      );
                    }}
                  >
                    使用
                  </button>
                ) : (
                  <button
                    className="btn sm primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      installSkill(item);
                    }}
                    disabled={installing === installingKey}
                  >
                    {installing === installingKey ? "安装中…" : "安装"}
                  </button>
                )}
                {needT && (
                  <button
                    className="btn sm ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      translateItem(skillCardKey(item), desc);
                    }}
                    disabled={translating[skillCardKey(item)]}
                  >
                    {translating[skillCardKey(item)] ? "翻译中…" : "翻译中文"}
                  </button>
                )}
                {item?.sourceUrl && (
                  <button
                    className="btn sm ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      openExternal(item.sourceUrl);
                    }}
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
        </div>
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
        <McpEditor
          initial={editor}
          saving={saving}
          onSave={saveMcp}
          onClose={() => setEditor(null)}
        />
      )}

      {mcpView && (
        <Modal
          title={mcpView.title || mcpView.name || "服务详情"}
          sub={mcpView.description || ""}
          onClose={() => setMcpView(null)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setMcpView(null)}>
                关闭
              </button>
              {mcpView.sourceUrl && (
                <button className="btn" onClick={() => openExternal(mcpView.sourceUrl)}>
                  打开来源
                </button>
              )}
              {mcpViewInstalled ? (
                <button
                  className="btn primary"
                  onClick={() => {
                    const row = mcpViewInstalled;
                    setMcpView(null);
                    usePluginNow("mcp", row.id, row.name, row.enabled === 1);
                  }}
                >
                  使用
                </button>
              ) : (
                <button
                  className="btn primary"
                  onClick={() => {
                    const item = mcpView;
                    setMcpView(null);
                    addMcpFromMarket(item);
                  }}
                >
                  添加
                </button>
              )}
            </>
          }
        >
          <div className="plugin-meta">
            {mcpView.logoUrl && (
              <img
                src={String(mcpView.logoUrl)}
                alt=""
                style={{ width: 34, height: 34, borderRadius: 8, objectFit: "cover" }}
              />
            )}
            <span className="badge">{mcpTransports(mcpView)}</span>
            {mcpView.downloads && Number(mcpView.downloads) > 0 ? (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <Download size={12} />
                {fmtCount(mcpView.downloads)}
              </span>
            ) : Number(mcpView.views ?? 0) > 0 ? (
              <span>热度 {fmtCount(mcpView.views)}</span>
            ) : null}
            {mcpView.author && <span>{mcpView.author}</span>}
            {(Array.isArray(mcpView.categories) ? mcpView.categories : [])
              .slice(0, 4)
              .map((c: string) => (
                <span key={c} className="badge">
                  {c}
                </span>
              ))}
          </div>
          {mcpViewLoading ? (
            <div className="empty">正在加载详情…</div>
          ) : mcpView.readme ? (
            <div className="plugin-skill-body">
              <Markdown body={String(mcpView.readme)} />
            </div>
          ) : (
            <div className="empty">暂无更多说明，添加后可查看工具列表</div>
          )}
        </Modal>
      )}

      {mcpLocal && (
        <Modal
          title={mcpLocal.name}
          sub={mcpLocal.description || ""}
          onClose={() => setMcpLocal(null)}
          wide
          footer={
            <button className="btn" onClick={() => setMcpLocal(null)}>
              关闭
            </button>
          }
        >
          <div className="plugin-meta">
            {mcpLocal.icon && (
              <img
                src={fileUrl(mcpLocal.icon)}
                alt=""
                style={{ width: 34, height: 34, borderRadius: 8, objectFit: "cover" }}
              />
            )}
            <span className="badge">
              {mcpLocal.transport === "stdio" ? "stdio" : "HTTP"}
            </span>
            <span
              className={`badge ${
                mcpLocal.status === "ready"
                  ? "ok"
                  : mcpLocal.status === "error"
                    ? "p0"
                    : ""
              }`}
            >
              {STATUS_LABEL[mcpLocal.status] ?? mcpLocal.status}
            </span>
            <span>{(mcpLocal.tools ?? []).length} 个工具</span>
          </div>
          <div className="plugin-desc" style={{ whiteSpace: "pre-wrap", marginTop: 10 }}>
            {mcpLocal.transport === "stdio"
              ? `${mcpLocal.command} ${(mcpLocal.args ?? []).join(" ")}`.trim()
              : mcpLocal.url}
          </div>
          {(mcpLocal.tools ?? []).length > 0 && (
            <div className="plugin-tool-list">
              {(mcpLocal.tools ?? []).map((t) => (
                <div key={t.name} className="plugin-tool-item">
                  <span className="plugin-tool-name">{t.name}</span>
                  <span className="plugin-tool-desc">{t.description || ""}</span>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {skillView && (
        <Modal
          title={skillView.item?.name || skillView.item?.slug || "技能详情"}
          sub={skillView.item?.description || ""}
          onClose={() => setSkillView(null)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setSkillView(null)}>
                关闭
              </button>
              {skillView.item?.sourceUrl && (
                <button
                  className="btn"
                  onClick={() => openExternal(skillView.item?.sourceUrl)}
                >
                  打开来源
                </button>
              )}
              {skillViewInstalled ? (
                <button
                  className="btn primary"
                  onClick={() => {
                    const row = skillViewInstalled;
                    setSkillView(null);
                    usePluginNow("skill", row.id, row.name, row.enabled === 1);
                  }}
                >
                  使用
                </button>
              ) : (
                !skillView.installed && (
                  <button
                    className="btn primary"
                    onClick={() => {
                      const item = skillView.item;
                      setSkillView(null);
                      installSkill(item);
                    }}
                  >
                    安装
                  </button>
                )
              )}
            </>
          }
        >
          <div className="plugin-meta">
            {skillView.item?.logoUrl && (
              <img
                src={fileUrl(skillView.item.logoUrl)}
                alt=""
                style={{ width: 34, height: 34, borderRadius: 8, objectFit: "cover" }}
              />
            )}
            <span className="badge">{skillView.item?.author || "社区"}</span>
            {skillView.item?.category && <span>{skillView.item.category}</span>}
            {Number(skillView.item?.installs ?? 0) > 0 && (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                <Download size={12} />
                {fmtCount(skillView.item.installs)}
              </span>
            )}
          </div>
          {skillView.loading ? (
            <div className="empty">正在获取 SKILL.md…</div>
          ) : skillView.error ? (
            <div className="notice danger">{skillView.error}</div>
          ) : skillView.body ? (
            <div className="plugin-skill-body">
              <Markdown body={skillView.body} />
            </div>
          ) : (
            <div className="empty">暂无预览内容</div>
          )}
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
