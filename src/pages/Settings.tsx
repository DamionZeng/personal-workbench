import { useEffect, useRef, useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  ArchiveRestore,
  Camera,
  ChevronRight,
  Download,
  FolderOpen,
  Info,
  Lock,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { BackupSummary } from "../types";
import { applyTheme } from "../store";
import { readSttConfig, readTtsConfig, resolveAiModel, sttReady, ttsCloudReady } from "../ai";
import { BUILTIN_TOOLS } from "../agent/tools/builtin";
import { DISABLED_TOOLS_KEY, parseDisabledTools } from "../agent/tools/preferences";
import { AiServiceDrawer, type AiServiceMode } from "../components/AiServiceDrawer";
import { ToolManagerDrawer } from "../components/ToolManagerDrawer";
import { fmtDateTime, todayStr } from "../utils";
import { Confirm, ErrorState, Modal, PasswordInput, Select, Switch, TimePicker } from "../components/Common";
import { PasswordGenerator, StrengthBar } from "../components/PasswordGenerator";

type TrashRow = {
  id: string;
  title: string;
  type: string;
  type_label: string;
  deleted_at: string;
};

function SettingRow({
  label,
  desc,
  children,
}: {
  label: string;
  desc?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="settings-row">
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13.5 }}>{label}</div>
        {desc && <div className="tiny muted" style={{ marginTop: 2 }}>{desc}</div>}
      </div>
      <div className="settings-ctrl">{children}</div>
    </div>
  );
}

function shortcutKeyName(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  const allowed =
    /^(Space|Enter|Tab|Backspace|Delete|Insert|Home|End|PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Escape|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|Backquote|Pause|ScrollLock|PrintScreen|F([1-9]|1[0-9]|2[0-4])|Numpad[0-9]|NumpadAdd|NumpadSubtract|NumpadMultiply|NumpadDivide|NumpadDecimal|NumpadEnter|NumpadEqual)$/;
  return allowed.test(code) ? code : "";
}

function ShortcutInput({
  value,
  onStart,
  onSave,
  onCancel,
}: {
  value: string;
  onStart: () => void;
  onSave: (value: string) => void;
  onCancel: () => void;
}) {
  const [capturing, setCapturing] = useState(false);
  const [hint, setHint] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const capturingRef = useRef(false);
  const skipCancelRef = useRef(false);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  useEffect(() => {
    return () => {
      if (capturingRef.current) {
        capturingRef.current = false;
        cancelRef.current();
      }
    };
  }, []);

  const begin = () => {
    if (capturingRef.current) return;
    capturingRef.current = true;
    skipCancelRef.current = false;
    setCapturing(true);
    setHint("");
    onStart();
  };

  return (
    <div
      ref={ref}
      tabIndex={0}
      className={`input shortcut-input${capturing ? " capturing" : ""}`}
      onClick={begin}
      onFocus={begin}
      onBlur={() => {
        if (!capturingRef.current) return;
        if (skipCancelRef.current) {
          skipCancelRef.current = false;
          return;
        }
        capturingRef.current = false;
        setCapturing(false);
        setHint("");
        onCancel();
      }}
      onKeyDown={(e) => {
        if (!capturingRef.current) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          skipCancelRef.current = true;
          capturingRef.current = false;
          setCapturing(false);
          setHint("");
          onCancel();
          ref.current?.blur();
          return;
        }
        if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return;

        const mods: string[] = [];
        if (e.ctrlKey) mods.push("Ctrl");
        if (e.altKey) mods.push("Alt");
        if (e.shiftKey) mods.push("Shift");
        if (e.metaKey) mods.push("Super");
        const key = shortcutKeyName(e.code);
        if (!key) {
          setHint("不支持该按键");
          return;
        }
        // 最多 3 个键（修饰键 + 1 个主键）
        if (mods.length + 1 > 3) {
          setHint("最多支持 3 个键");
          return;
        }
        // 单键只允许功能键，避免全局占用字母、数字等正常输入
        const standaloneSafe = /^(F([1-9]|1[0-9]|2[0-4])|Pause|ScrollLock|PrintScreen)$/.test(key);
        if (mods.length === 0 && !standaloneSafe) {
          setHint("单键仅支持 F1-F24 等功能键");
          return;
        }
        // Shift + 字符会干扰正常输入（如 Shift+A），只允许搭配功能键
        if (mods.length === 1 && mods[0] === "Shift" && !standaloneSafe) {
          setHint("Shift + 字符会干扰输入，请加 Ctrl 或 Alt");
          return;
        }
        skipCancelRef.current = true;
        capturingRef.current = false;
        setCapturing(false);
        setHint("");
        onSave([...mods, key].join("+"));
        ref.current?.blur();
      }}
    >
      {capturing ? hint || "请按下组合键…" : value || "点击后按下快捷键"}
    </div>
  );
}

export function SettingsPage() {
  const settings = useApp((s) => s.settings);
  const updateSetting = useApp((s) => s.updateSetting);
  const loadSettings = useApp((s) => s.loadSettings);
  const vault = useApp((s) => s.vault);
  const refreshVault = useApp((s) => s.refreshVault);
  const settingsVersion = useApp((s) => s.versions.settings);
  const bump = useApp((s) => s.bump);
  const toast = useApp((s) => s.toast);

  const [info, setInfo] = useState<{ version: string; data_dir: string; db_path: string; custom?: boolean } | null>(null);
  const [defaultDir, setDefaultDir] = useState("");
  const [pendingDir, setPendingDir] = useState("");
  const [dirBusy, setDirBusy] = useState(false);
  const [trash, setTrash] = useState<TrashRow[]>([]);
  const [trashError, setTrashError] = useState("");
  const [confirmPurge, setConfirmPurge] = useState<TrashRow | null>(null);

  const [profileOpen, setProfileOpen] = useState(false);
  const [pName, setPName] = useState("");
  const [pTitle, setPTitle] = useState("");
  const [pEmail, setPEmail] = useState("");
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarVer, setAvatarVer] = useState(0);

  const [pwOpen, setPwOpen] = useState(false);
  const [pgenOpen, setPgenOpen] = useState(false);
  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [newPw2, setNewPw2] = useState("");
  const [pwError, setPwError] = useState("");

  const [aiMode, setAiMode] = useState<AiServiceMode | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportPw, setExportPw] = useState("");
  const [exporting, setExporting] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importPath, setImportPath] = useState("");
  const [importPw, setImportPw] = useState("");
  const [importSummary, setImportSummary] = useState<BackupSummary | null>(null);
  const [importMode, setImportMode] = useState<"merge" | "overwrite">("merge");
  const [overwriteText, setOverwriteText] = useState("");
  const [importing, setImporting] = useState(false);

  const aiServiceOpenRequest = useApp((s) => s.aiServiceOpenRequest);
  const clearAiServiceOpenRequest = useApp((s) => s.clearAiServiceOpenRequest);

  // 从助手提示「去配置」跳转过来时，直接打开 AI 服务抽屉
  useEffect(() => {
    if (!aiServiceOpenRequest) return;
    setAiMode("chat");
    clearAiServiceOpenRequest();
  }, [aiServiceOpenRequest, clearAiServiceOpenRequest]);

  const get = (key: string, fallback = "") => settings[key] ?? fallback;

  const displayName = (settings.profile_name ?? "").trim() || "Damion";
  const displayTitle = (settings.profile_title ?? "").trim() || "本地账户";
  const avatarPath = settings.profile_avatar ?? "";
  const avatarSrc = avatarPath
    ? `${convertFileSrc(avatarPath)}${avatarVer ? `?v=${avatarVer}` : ""}`
    : "";
  const profileDirty =
    pName !== (settings.profile_name ?? "") ||
    pTitle !== (settings.profile_title ?? "") ||
    pEmail !== (settings.profile_email ?? "");

  const ai = resolveAiModel(settings);
  const stt = readSttConfig(settings);
  const tts = readTtsConfig(settings);
  const ttsModeLabel =
    tts.provider === "system" ? "系统语音" : tts.provider === "cloud" ? "云端语音" : "自动";
  const disabledToolCount = parseDisabledTools(settings[DISABLED_TOOLS_KEY]).size;

  useEffect(() => {
    api.appInfo().then(setInfo).catch(() => undefined);
    api.backupDefaultDir().then(setDefaultDir).catch(() => undefined);
    loadSettings();
  }, []);

  const loadTrash = () => {
    api
      .trashList()
      .then((list) => {
        setTrash(list);
        setTrashError("");
      })
      .catch((e) => setTrashError(String(e)));
  };

  useEffect(() => {
    loadTrash();
  }, [settingsVersion]);

  useEffect(() => {
    setPName(settings.profile_name ?? "");
    setPTitle(settings.profile_title ?? "");
    setPEmail(settings.profile_email ?? "");
  }, [settings.profile_name, settings.profile_title, settings.profile_email]);

  const setBg = async (key: string, value: string) => {
    try {
      await updateSetting(key, value);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const saveVoiceShortcut = async (value: string) => {
    try {
      await updateSetting("voice_shortcut", value);
      await api.shortcutCaptureMode(false);
      toast(`唤醒快捷键已设为 ${value}`, "success");
    } catch (e) {
      await api.shortcutCaptureMode(false).catch(() => undefined);
      toast(String(e), "error");
    }
  };

  const pickAvatar = async () => {
    const file = await open({
      multiple: false,
      title: "选择头像",
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }],
    });
    if (typeof file !== "string" || !file) return;
    setAvatarBusy(true);
    try {
      const saved = await api.saveAvatar(file);
      await updateSetting("profile_avatar", saved);
      setAvatarVer(Date.now());
      toast("头像已更新", "success");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setAvatarBusy(false);
    }
  };

  const removeAvatar = async () => {
    try {
      await updateSetting("profile_avatar", "");
      setAvatarVer(Date.now());
      toast("已移除头像", "info");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const resetProfile = () => {
    setPName(settings.profile_name ?? "");
    setPTitle(settings.profile_title ?? "");
    setPEmail(settings.profile_email ?? "");
  };

  const openProfile = () => {
    resetProfile();
    setProfileOpen(true);
  };

  const saveProfile = async () => {
    try {
      await updateSetting("profile_name", pName.trim());
      await updateSetting("profile_title", pTitle.trim());
      await updateSetting("profile_email", pEmail.trim());
      setProfileOpen(false);
      toast("个人资料已保存", "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const pickDataDir = async () => {
    const dir = await open({ directory: true, multiple: false, title: "选择数据目录" });
    if (typeof dir === "string" && dir) setPendingDir(dir);
  };

  const applyDataDir = async () => {
    if (!pendingDir) return;
    setDirBusy(true);
    try {
      const res = await api.setDataDir(pendingDir);
      setPendingDir("");
      setDirBusy(false);
      toast(
        res.restart_required ? "数据目录已切换，请重启应用生效" : "数据目录已更新，正在重启…",
        "success",
      );
    } catch (e) {
      toast(String(e), "error");
      setDirBusy(false);
    }
  };

  const changePassword = async () => {
    setPwError("");
    if (newPw.length < 6) {
      setPwError("新密码至少 6 个字符");
      return;
    }
    if (newPw !== newPw2) {
      setPwError("两次输入不一致");
      return;
    }
    try {
      await api.vaultChangePassword(oldPw, newPw);
      setPwOpen(false);
      setOldPw("");
      setNewPw("");
      setNewPw2("");
      toast("主密码已更新", "success");
    } catch (e) {
      setPwError(String(e));
    }
  };

  const doExport = async () => {
    if (exportPw.length < 10) {
      toast("备份密码至少 10 个字符", "error");
      return;
    }
    const dir = get("backup_dir") || defaultDir;
    const hm = new Date().toTimeString().slice(0, 5).replace(":", "");
    const path = await save({
      defaultPath: `${dir}\\workbench-${todayStr()}-${hm}.pwbak`,
      filters: [{ name: "工作台备份", extensions: ["pwbak", "json"] }],
    });
    if (!path) return;
    setExporting(true);
    try {
      await api.backupExport(path, exportPw);
      setExportOpen(false);
      setExportPw("");
      toast("备份已导出", "success");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setExporting(false);
    }
  };

  const pickImport = async () => {
    const file = await open({
      multiple: false,
      filters: [{ name: "工作台备份", extensions: ["pwbak", "json"] }],
    });
    if (!file || typeof file !== "string") return;
    setImportPath(file);
    setImportPw("");
    setImportSummary(null);
    setImportMode("merge");
    setOverwriteText("");
    setImportOpen(true);
  };

  const inspect = async () => {
    try {
      const summary = await api.backupInspect(importPath, importPw);
      setImportSummary(summary);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const doImport = async () => {
    if (importMode === "overwrite" && overwriteText.trim() !== "覆盖") {
      toast("请输入「覆盖」以确认", "error");
      return;
    }
    setImporting(true);
    try {
      await api.backupImport(importPath, importPw, importMode);
      setImportOpen(false);
      await loadSettings();
      await refreshVault();
      bump();
      toast("导入完成，保险库已锁定", "success");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head" style={{ maxWidth: 760, width: "100%", margin: "0 auto 18px" }}>
        <div>
          <h1>设置</h1>
        </div>
      </div>

      <div className="page-body">
        <div className="settings-wrap">
          <div className="card settings-card">
            <h3>个人资料</h3>
            <button className="profile-entry" onClick={openProfile}>
              <span className="profile-entry-avatar">
                {avatarSrc ? <img src={avatarSrc} alt="" /> : displayName.slice(0, 1).toUpperCase()}
              </span>
              <span className="profile-entry-text">
                <span className="nm">{displayName}</span>
                <span className="st">{displayTitle}</span>
              </span>
              <span className="profile-entry-action">
                编辑 <ChevronRight size={14} />
              </span>
            </button>
          </div>

          <div className="card settings-card">
            <h3>外观</h3>
            <SettingRow label="主题" desc="跟随系统时会随 Windows 明暗模式切换">
              <div className="seg">
                {[
                  ["light", "浅色"],
                  ["dark", "深色"],
                  ["system", "跟随系统"],
                ].map(([v, label]) => (
                  <button
                    key={v}
                    className={get("theme", "system") === v ? "on" : ""}
                    onClick={() => {
                      setBg("theme", v);
                      applyTheme(v);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </SettingRow>
          </div>

          <div className="card settings-card">
            <h3>AI 服务</h3>
            <div className="ai-entry-list">
              <button className="ai-entry" onClick={() => setAiMode("chat")}>
                <span className="ai-entry-text">
                  <span className="nm">
                    {ai.current ? ai.current.name : "对话模型 · 尚未添加"}
                    {ai.current && <span className="ai-model-tag">{ai.current.model}</span>}
                  </span>
                  <span className="st">
                    {ai.list.length === 0
                      ? "点击添加接口与 API Key"
                      : `共 ${ai.list.length} 个模型 · 默认 ${
                          ai.current?.name ?? "未设置"
                        }`}
                  </span>
                </span>
                <span className="profile-entry-action">
                  管理 <ChevronRight size={14} />
                </span>
              </button>

              <button className="ai-entry" onClick={() => setAiMode("stt")}>
                <span className="ai-entry-text">
                  <span className="nm">
                    语音转文字
                    {sttReady(stt) && <span className="ai-model-tag">{stt.model}</span>}
                  </span>
                  <span className="st">
                    {sttReady(stt)
                      ? `${stt.model} · 已配置转写接口`
                      : "未配置 · 点击填写转写接口与 API Key"}
                  </span>
                </span>
                <span className="profile-entry-action">
                  管理 <ChevronRight size={14} />
                </span>
              </button>

              <button className="ai-entry" onClick={() => setAiMode("tts")}>
                <span className="ai-entry-text">
                  <span className="nm">
                    语音播报
                    <span className="ai-model-tag">{ttsModeLabel}</span>
                  </span>
                  <span className="st">
                    {tts.provider === "system"
                      ? "系统语音 · 免费离线"
                      : tts.provider === "cloud"
                        ? ttsCloudReady(tts)
                          ? `${tts.model} · 音色 ${tts.voice}`
                          : "未配置 · 点击填写云端语音接口"
                        : ttsCloudReady(tts)
                          ? `自动 · 优先云端（${tts.model}）`
                          : "自动 · 未配置云端时使用系统语音"}
                  </span>
                </span>
                <span className="profile-entry-action">
                  管理 <ChevronRight size={14} />
                </span>
              </button>
            </div>
          </div>

          <div className="card settings-card">
            <h3>工具管理</h3>
            <button className="ai-entry" onClick={() => setToolsOpen(true)}>
              <span className="ai-entry-text">
                <span className="nm">Agent 内置工具</span>
                <span className="st">
                  已启用 {BUILTIN_TOOLS.length - disabledToolCount} / {BUILTIN_TOOLS.length}
                  {" · "}关闭后助手将不再看到该工具
                </span>
              </span>
              <span className="profile-entry-action">
                管理 <ChevronRight size={14} />
              </span>
            </button>
          </div>

          <div className="card settings-card">
            <h3>安全</h3>
            <SettingRow label="自动锁定" desc="无操作一段时间后自动锁定保险库">
              <Select
                size="sm"
                style={{ width: 130 }}
                value={get("auto_lock_minutes", "10")}
                onChange={(v) => setBg("auto_lock_minutes", v)}
                options={[
                  { value: "0", label: "从不" },
                  { value: "1", label: "1 分钟" },
                  { value: "5", label: "5 分钟" },
                  { value: "10", label: "10 分钟" },
                  { value: "15", label: "15 分钟" },
                  { value: "30", label: "30 分钟" },
                  { value: "60", label: "60 分钟" },
                ]}
                ariaLabel="自动锁定"
              />
            </SettingRow>
            <SettingRow label="锁定时清空剪贴板" desc="避免敏感内容留在系统剪贴板">
              <Switch
                on={get("clear_clipboard_on_lock", "true") === "true"}
                onChange={(v) => setBg("clear_clipboard_on_lock", String(v))}
              />
            </SettingRow>
            <SettingRow label="防截屏保护" desc="仅在解锁后的保险库页面生效，阻止其被截屏或录屏">
              <Switch
                on={get("screenshot_protect", "true") === "true"}
                onChange={(v) => setBg("screenshot_protect", String(v))}
              />
            </SettingRow>
            <SettingRow label="Windows Hello 快速解锁" desc="当前系统或版本暂不支持，解锁请使用主密码">
              <button className="btn sm" disabled>
                暂不可用
              </button>
            </SettingRow>
            <SettingRow label="密码生成器" desc="生成高强度随机密码，可直接复制">
              <button className="btn sm" onClick={() => setPgenOpen(true)}>
                打开
              </button>
            </SettingRow>
            <SettingRow label="主密码">
              <div className="row" style={{ gap: 6 }}>
                <button className="btn sm" onClick={() => setPwOpen(true)}>
                  <Lock size={13} /> 修改
                </button>
                <button
                  className="btn sm"
                  disabled={!vault.unlocked}
                  onClick={async () => {
                    await api.vaultLock();
                    await refreshVault();
                    bump("vault");
                    toast("保险库已锁定", "info");
                  }}
                >
                  立即锁定
                </button>
              </div>
            </SettingRow>
          </div>

          <div className="card settings-card">
            <h3>剪贴板</h3>
            <SettingRow label="记录剪贴板历史" desc="明文保存最近 100 条 / 24 小时，来自保险库的复制不会被记录">
              <Switch
                on={get("clipboard_enabled", "true") === "true"}
                onChange={(v) => {
                  api
                    .clipboardSetEnabled(v, false)
                    .then(() => {
                      bump("clipboard");
                      loadSettings();
                    })
                    .catch((e) => toast(String(e), "error"));
                }}
              />
            </SettingRow>
            <SettingRow label="敏感内容自动清除" desc="复制密码后自动从系统剪贴板清除">
              <Select
                size="sm"
                style={{ width: 124 }}
                value={get("clipboard_clear_secs", "20")}
                onChange={(v) => setBg("clipboard_clear_secs", v)}
                options={[
                  { value: "10", label: "10 秒" },
                  { value: "20", label: "20 秒" },
                  { value: "30", label: "30 秒" },
                  { value: "60", label: "60 秒" },
                  { value: "0", label: "不自动清除" },
                ]}
                ariaLabel="剪贴板清除时间"
              />
            </SettingRow>
          </div>

          <div className="card settings-card">
            <h3>提醒与通知</h3>
            <SettingRow label="每日提醒时间" desc="每日汇总提醒的发送时间">
              <TimePicker
                style={{ width: 110 }}
                clearable={false}
                value={get("reminder_time", "09:00")}
                onChange={(v) => setBg("reminder_time", v)}
              />
            </SettingRow>
            <SettingRow label="免打扰时段" desc="此时段内不发送系统通知，提醒仍会记录">
              <div className="row" style={{ gap: 6 }}>
                <TimePicker
                  style={{ width: 100 }}
                  clearable={false}
                  value={get("dnd_start", "22:00")}
                  onChange={(v) => setBg("dnd_start", v)}
                />
                <span className="muted tiny">至</span>
                <TimePicker
                  style={{ width: 100 }}
                  clearable={false}
                  value={get("dnd_end", "08:00")}
                  onChange={(v) => setBg("dnd_end", v)}
                />
                <Switch
                  on={get("dnd_enabled", "true") === "true"}
                  onChange={(v) => setBg("dnd_enabled", String(v))}
                />
              </div>
            </SettingRow>
          </div>

          <div className="card settings-card">
            <h3>启动与窗口</h3>
            <SettingRow label="启动方式">
              <div className="seg">
                {[
                  ["window", "显示主窗口"],
                  ["tray", "仅托盘"],
                ].map(([v, label]) => (
                  <button
                    key={v}
                    className={get("startup", "window") === v ? "on" : ""}
                    onClick={() => setBg("startup", v)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </SettingRow>
            <SettingRow label="关闭主窗口时">
              <div className="seg">
                {[
                  ["tray", "最小化到托盘"],
                  ["quit", "退出应用"],
                ].map(([v, label]) => (
                  <button
                    key={v}
                    className={get("close_action", "tray") === v ? "on" : ""}
                    onClick={() => setBg("close_action", v)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </SettingRow>
            <SettingRow label="开机自启" desc="登录 Windows 后自动启动（默认最小化到托盘）">
              <Switch
                on={get("autostart", "false") === "true"}
                onChange={async (v) => {
                  try {
                    await api.setAutostart(v);
                    await setBg("autostart", String(v));
                    toast(v ? "已开启开机自启" : "已关闭开机自启", "success");
                  } catch (e) {
                    toast(String(e), "error");
                  }
                }}
              />
            </SettingRow>
            <SettingRow label="robo 快捷输入" desc="全局快捷键 Alt+Space 显示桌宠并聚焦输入框">
              <Switch
                on={get("quick_capture_enabled", "true") === "true"}
                onChange={(v) => setBg("quick_capture_enabled", String(v))}
              />
            </SettingRow>
            <SettingRow
              label="唤醒快捷键"
              desc="点击后直接按下 1~3 个键，保存后立即生效；待机不占用麦克风"
            >
              <ShortcutInput
                value={get("voice_shortcut", "Ctrl+Alt+Space")}
                onStart={() => {
                  void api
                    .shortcutCaptureMode(true)
                    .catch((e) => toast(String(e), "error"));
                }}
                onSave={(value) => void saveVoiceShortcut(value)}
                onCancel={() => {
                  void api
                    .shortcutCaptureMode(false)
                    .catch((e) => toast(String(e), "error"));
                }}
              />
            </SettingRow>
            <SettingRow
              label="静默自动结束"
              desc="连续对话中无人说话超过该时长后自动退出"
            >
              <div className="seg">
                {["30", "60", "90", "180"].map((v) => (
                  <button
                    key={v}
                    className={get("voice_auto_end_secs", "60") === v ? "on" : ""}
                    onClick={() => void setBg("voice_auto_end_secs", v)}
                  >
                    {v} 秒
                  </button>
                ))}
              </div>
            </SettingRow>
            <SettingRow label="全屏应用时也可唤起" desc="关闭后，全屏游戏或演示中不会弹出">
              <Switch
                on={get("quick_capture_allow_fullscreen", "false") === "true"}
                onChange={(v) => setBg("quick_capture_allow_fullscreen", String(v))}
              />
            </SettingRow>
          </div>

          <div className="card settings-card">
            <h3>数据与备份</h3>
            <SettingRow label="自动备份" desc="退出应用时自动生成一份加密备份">
              <Switch
                on={get("backup_auto", "false") === "true"}
                onChange={(v) => setBg("backup_auto", String(v))}
              />
            </SettingRow>
            <SettingRow label="备份目录" desc={get("backup_dir") || defaultDir || "默认数据目录下的 backups"}>
              <div className="row" style={{ gap: 6 }}>
                <button
                  className="btn sm"
                  onClick={async () => {
                    const dir = await open({ directory: true, multiple: false });
                    if (typeof dir === "string") {
                      await setBg("backup_dir", dir);
                      toast("备份目录已更新", "success");
                    }
                  }}
                >
                  <FolderOpen size={13} /> 选择
                </button>
                <button
                  className="btn sm"
                  onClick={() => {
                    const dir = get("backup_dir") || defaultDir;
                    if (!dir) {
                      toast("备份目录尚未设置", "error");
                      return;
                    }
                    api.openDir(dir).catch((e) => toast(String(e), "error"));
                  }}
                >
                  打开
                </button>
              </div>
            </SettingRow>
            <SettingRow label="导出备份" desc="整库加密备份，需要主密码；不含明文敏感数据">
              <button className="btn sm" onClick={() => setExportOpen(true)}>
                <Download size={13} /> 导出
              </button>
            </SettingRow>
            <SettingRow label="导入备份" desc="导入前会自动生成快照；覆盖模式需要输入确认">
              <button className="btn sm" onClick={pickImport}>
                <Upload size={13} /> 导入
              </button>
            </SettingRow>
            {info && (
              <SettingRow label="数据目录" desc={info.db_path}>
                <div className="row" style={{ gap: 6 }}>
                  <span className="badge">v{info.version}</span>
                  {info.custom && <span className="badge">自定义</span>}
                  <button
                    className="btn sm"
                    onClick={() => api.openDir(info.data_dir).catch((e) => toast(String(e), "error"))}
                  >
                    打开
                  </button>
                  <button className="btn sm" onClick={pickDataDir}>
                    <FolderOpen size={13} /> 更改
                  </button>
                </div>
              </SettingRow>
            )}
            <div className="notice accent" style={{ margin: "12px 0 16px" }}>
              <ShieldCheck size={14} style={{ marginTop: 2 }} />
              <span>保险库内容仅以密文形式进入备份，恢复时需要正确的主密码或备份密码。</span>
            </div>
          </div>

          <div className="card settings-card">
            <h3>回收站</h3>
            {trashError ? (
              <ErrorState message={trashError} onRetry={loadTrash} />
            ) : trash.length === 0 ? (
              <p className="tiny muted" style={{ paddingBottom: 14 }}>
                回收站是空的。删除的任务、备忘、到期项与保险库条目会保留 30 天。
              </p>
            ) : (
              trash.map((r) => (
                <div key={`${r.type}-${r.id}`} className="settings-row">
                  <div className="row" style={{ minWidth: 0, gap: 8 }}>
                    <span className="badge">{r.type_label}</span>
                    <span style={{ fontSize: 13 }}>{r.title}</span>
                    <span className="tiny muted">{fmtDateTime(r.deleted_at)}</span>
                  </div>
                  <div className="settings-ctrl row" style={{ gap: 4 }}>
                    <button
                      className="btn sm"
                      onClick={async () => {
                        try {
                          await api.trashRestore(r.id, r.type);
                          bump();
                          toast("已恢复", "success");
                        } catch (e) {
                          toast(String(e), "error");
                        }
                      }}
                    >
                      <ArchiveRestore size={12} /> 恢复
                    </button>
                    <button className="btn sm danger" onClick={() => setConfirmPurge(r)}>
                      彻底删除
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="card settings-card">
            <h3>关于</h3>
            <SettingRow label="个人工作台" desc="本地优先 · 敏感信息加密 · 无云端同步">
              <span className="row tiny muted" style={{ gap: 6 }}>
                <Info size={13} /> {info?.version ?? "—"}
              </span>
            </SettingRow>
          </div>
        </div>
      </div>

      {profileOpen && (
        <Modal
          title="个人资料"
          sub="修改昵称、签名与头像，仅保存在本机"
          drawer
          onClose={() => !avatarBusy && setProfileOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setProfileOpen(false)} disabled={avatarBusy}>
                取消
              </button>
              <button className="btn primary" onClick={saveProfile} disabled={!profileDirty || avatarBusy}>
                保存
              </button>
            </>
          }
        >
          <div className="profile-edit">
            <div className="profile-avatar-col">
              <button
                className="avatar-picker"
                onClick={pickAvatar}
                disabled={avatarBusy}
                title="更换头像"
                aria-label="更换头像"
              >
                {avatarSrc ? <img src={avatarSrc} alt="头像" /> : displayName.slice(0, 1).toUpperCase()}
                <span className="avatar-mask">
                  <Camera size={18} />
                </span>
              </button>
              <div className="avatar-tools">
                <button className="link-btn" onClick={pickAvatar} disabled={avatarBusy}>
                  {avatarBusy ? "处理中…" : "上传头像"}
                </button>
                {avatarPath && (
                  <button className="link-btn muted" onClick={removeAvatar} disabled={avatarBusy}>
                    移除
                  </button>
                )}
              </div>
            </div>
            <div className="profile-fields">
              <div className="field">
                <label>昵称</label>
                <input
                  className="input"
                  value={pName}
                  maxLength={40}
                  placeholder="Damion"
                  onChange={(e) => setPName(e.target.value)}
                />
              </div>
              <div className="field">
                <label>签名</label>
                <input
                  className="input"
                  value={pTitle}
                  maxLength={60}
                  placeholder="本地账户"
                  onChange={(e) => setPTitle(e.target.value)}
                />
              </div>
              <div className="field">
                <label>邮箱</label>
                <input
                  className="input"
                  type="email"
                  value={pEmail}
                  maxLength={120}
                  placeholder="可选，仅本地保存"
                  onChange={(e) => setPEmail(e.target.value)}
                />
              </div>
            </div>
          </div>
        </Modal>
      )}

      {aiMode && <AiServiceDrawer mode={aiMode} onClose={() => setAiMode(null)} />}
      {toolsOpen && <ToolManagerDrawer onClose={() => setToolsOpen(false)} />}

      {pendingDir && (
        <Modal
          title="更改数据目录"
          sub={pendingDir}
          onClose={() => !dirBusy && setPendingDir("")}
          footer={
            <>
              <button className="btn" onClick={() => setPendingDir("")} disabled={dirBusy}>
                取消
              </button>
              <button className="btn primary" onClick={applyDataDir} disabled={dirBusy}>
                {dirBusy ? "正在迁移…" : "迁移并重启"}
              </button>
            </>
          }
        >
          <p className="tiny muted" style={{ lineHeight: 1.8 }}>
            当前数据会迁移到新目录，完成后应用自动重启。若目标目录已存在工作台数据，则直接使用该目录的数据，不会覆盖。
          </p>
          <div className="notice accent" style={{ marginTop: 12 }}>
            <Info size={14} style={{ marginTop: 2 }} />
            <span>迁移期间请不要关闭应用；自定义目录需保持可访问，否则下次启动会回退到默认目录。</span>
          </div>
        </Modal>
      )}

      {pgenOpen && <PasswordGenerator onClose={() => setPgenOpen(false)} />}

      {pwOpen && (
        <Modal
          title="修改主密码"
          sub="修改后旧密码立即失效"
          onClose={() => setPwOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setPwOpen(false)}>
                取消
              </button>
              <button className="btn primary" onClick={changePassword}>
                确认修改
              </button>
            </>
          }
        >
          <div className="field">
            <label>当前主密码</label>
            <PasswordInput value={oldPw} onChange={setOldPw} autoFocus />
          </div>
          <div className="field">
            <label>新主密码</label>
            <PasswordInput value={newPw} onChange={setNewPw} />
            {newPw && (
              <div style={{ marginTop: 7 }}>
                <StrengthBar password={newPw} />
              </div>
            )}
          </div>
          <div className="field">
            <label>再次输入新主密码</label>
            <PasswordInput value={newPw2} onChange={setNewPw2} />
          </div>
          {pwError && <div className="tiny" style={{ color: "var(--danger)" }}>{pwError}</div>}
        </Modal>
      )}

      {exportOpen && (
        <Modal
          title="导出加密备份"
          sub="备份文件需要密码才能恢复"
          onClose={() => setExportOpen(false)}
          footer={
            <>
              <button className="btn" onClick={() => setExportOpen(false)}>
                取消
              </button>
              <button className="btn primary" onClick={doExport} disabled={exporting}>
                {exporting ? "正在导出…" : "选择位置并导出"}
              </button>
            </>
          }
        >
          <div className="field">
            <label>备份密码</label>
            <PasswordInput
              value={exportPw}
              onChange={setExportPw}
              placeholder="至少 10 个字符，可与主密码不同"
              autoFocus
            />
          </div>
          <div className="notice warn">
            <Info size={14} style={{ marginTop: 2 }} />
            <span>备份包含全部数据（敏感区为密文）。密码遗忘将无法恢复该备份。</span>
          </div>
        </Modal>
      )}

      {importOpen && (
        <Modal
          title="导入备份"
          sub={importPath}
          onClose={() => setImportOpen(false)}
          wide
          footer={
            <>
              <button className="btn" onClick={() => setImportOpen(false)}>
                取消
              </button>
              {!importSummary ? (
                <button className="btn primary" onClick={inspect} disabled={!importPw}>
                  校验备份
                </button>
              ) : (
                <button className="btn primary" onClick={doImport} disabled={importing}>
                  {importing ? "正在导入…" : "开始导入"}
                </button>
              )}
            </>
          }
        >
          {!importSummary ? (
            <>
              <div className="field">
                <label>备份密码</label>
                <PasswordInput value={importPw} onChange={setImportPw} autoFocus />
              </div>
              <div className="notice">
                <Info size={14} style={{ marginTop: 2 }} />
                <span>导入前会自动生成当前数据库快照，可在数据目录的 snapshots 中找回。</span>
              </div>
            </>
          ) : (
            <>
              <div className="card" style={{ padding: "12px 16px", marginBottom: 14 }}>
                <div className="tiny muted" style={{ marginBottom: 8 }}>
                  备份内容
                </div>
                <div className="row wrap" style={{ gap: 18 }}>
                  {[
                    ["保险库条目", importSummary.vault_items],
                    ["任务", importSummary.tasks],
                    ["备忘", importSummary.notes],
                    ["到期项", importSummary.expiry_items],
                  ].map(([label, count]) => (
                    <div key={label as string}>
                      <div style={{ fontSize: 18, fontWeight: 700 }}>{count as number}</div>
                      <div className="tiny muted">{label as string}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="field">
                <label>导入方式</label>
                <div className="seg" style={{ width: "100%" }}>
                  <button
                    className={importMode === "merge" ? "on" : ""}
                    style={{ flex: 1 }}
                    onClick={() => setImportMode("merge")}
                  >
                    合并（保留较新）
                  </button>
                  <button
                    className={importMode === "overwrite" ? "on" : ""}
                    style={{ flex: 1 }}
                    onClick={() => setImportMode("overwrite")}
                  >
                    覆盖（替换全部）
                  </button>
                </div>
              </div>

              {importMode === "overwrite" && (
                <>
                  <div className="notice danger" style={{ marginBottom: 10 }}>
                    <Trash2 size={14} style={{ marginTop: 2 }} />
                    <span>覆盖会删除当前所有数据，仅保留导入内容。此操作不可撤销。</span>
                  </div>
                  <div className="field">
                    <label>输入「覆盖」以确认</label>
                    <input
                      className="input"
                      value={overwriteText}
                      placeholder="覆盖"
                      onChange={(e) => setOverwriteText(e.target.value)}
                    />
                  </div>
                </>
              )}

              <p className="tiny muted" style={{ margin: 0 }}>
                导入完成后保险库会自动锁定，需要使用导入数据对应的主密码解锁。
              </p>
            </>
          )}
        </Modal>
      )}

      {confirmPurge && (
        <Confirm
          title="彻底删除"
          message={`「${confirmPurge.title}」将被永久删除，无法恢复。`}
          confirmText="彻底删除"
          danger
          onClose={() => setConfirmPurge(null)}
          onConfirm={async () => {
            try {
              await api.trashPurge(confirmPurge.id, confirmPurge.type);
              bump();
              toast("已彻底删除", "info");
            } catch (e) {
              toast(String(e), "error");
            }
          }}
        />
      )}
    </div>
  );
}
