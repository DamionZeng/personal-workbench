import { useEffect, useRef, useState } from "react";
import {
  Box,
  Copy,
  Eye,
  EyeOff,
  Globe,
  IdCard,
  KeyRound,
  Lock,
  LockOpen,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Server,
  Shield,
  Trash2,
  Unlock,
  User,
  Wallet,
  Wand2,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { VaultItem } from "../types";
import { cn, relativeTime, tagClass, todayStr } from "../utils";
import {
  Checkbox,
  Confirm,
  ContextMenu,
  DatePicker,
  Empty,
  Modal,
  PasswordInput,
  Select,
  TagPicker,
} from "../components/Common";
import { PasswordGenerator, StrengthBar, passwordStrength } from "../components/PasswordGenerator";
import { VAULT_TYPES, VAULT_STATUS_LABEL, cycleLabel, fieldOf, typeDef, typeLabel } from "../vaultTemplates";

const ICONS: Record<string, any> = {
  user: User,
  key: KeyRound,
  id: IdCard,
  card: Wallet,
  shield: Shield,
  server: Server,
  globe: Globe,
  repeat: Repeat,
  box: Box,
};

function TypeIcon({ type, size = 15 }: { type: string; size?: number }) {
  const Icon = ICONS[typeDef(type)?.icon ?? "box"] ?? Box;
  return <Icon size={size} />;
}

export function Vault() {
  const vault = useApp((s) => s.vault);
  if (!vault.initialized) return <VaultSetup />;
  if (!vault.unlocked) return <VaultLock />;
  return <VaultMain />;
}

function VaultSetup() {
  const refreshVault = useApp((s) => s.refreshVault);
  const bump = useApp((s) => s.bump);
  const toast = useApp((s) => s.toast);
  const [pw, setPw] = useState("");
  const [confirm, setConfirm] = useState("");
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const strength = passwordStrength(pw);
  const weak = strength.level === 0;

  const submit = async () => {
    setError("");
    if (pw.length < 6) {
      setError("主密码至少 6 个字符");
      return;
    }
    if (pw !== confirm) {
      setError("两次输入不一致");
      return;
    }
    if (weak && !ack) {
      setError("当前密码强度不足，请勾选确认后再继续");
      return;
    }
    setBusy(true);
    try {
      await api.vaultInit(pw);
      await refreshVault();
      bump();
      toast("保险库已创建并解锁", "success");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>保险库</h1>
          <p>敏感信息使用主密码加密保存</p>
        </div>
      </div>
      <div className="page-body">
        <div className="vault-lock">
          <div className="seal">
            <Lock size={24} />
          </div>
          <h2>设置主密码</h2>
          <p>主密码用于加密保险库，遗忘后无法恢复，也不会在任何界面回显。</p>

          <div className="field" style={{ textAlign: "left" }}>
            <label>主密码</label>
            <PasswordInput value={pw} onChange={setPw} placeholder="至少 6 个字符" autoFocus />
            {pw.length > 0 && (
              <div style={{ marginTop: 7 }}>
                <StrengthBar password={pw} />
              </div>
            )}
          </div>
          <div className="field" style={{ textAlign: "left" }}>
            <label>再次输入</label>
            <PasswordInput value={confirm} onChange={setConfirm} placeholder="重复输入主密码" />
          </div>

          {weak && pw.length > 0 && (
            <div style={{ display: "flex", justifyContent: "flex-start", marginBottom: 12 }}>
              <Checkbox checked={ack} onChange={setAck} label="我了解弱密码的风险，仍要使用" />
            </div>
          )}

          {error && (
            <div className="tiny" style={{ color: "var(--danger)", marginBottom: 10, textAlign: "left" }}>
              {error}
            </div>
          )}

          <button className="btn primary" style={{ width: "100%" }} onClick={submit} disabled={busy}>
            {busy ? "正在创建…" : "创建保险库"}
          </button>
          <p className="tiny muted" style={{ marginTop: 12, marginBottom: 0 }}>
            加密参数：Argon2id + AES-256-GCM，密钥仅保存在内存中
          </p>
        </div>
      </div>
    </div>
  );
}

function VaultLock() {
  const vault = useApp((s) => s.vault);
  const refreshVault = useApp((s) => s.refreshVault);
  const bump = useApp((s) => s.bump);
  const [pw, setPw] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(vault.cooldown);

  useEffect(() => {
    setCooldown(vault.cooldown);
  }, [vault.cooldown]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [cooldown > 0]);

  const unlock = async () => {
    if (!pw) return;
    setBusy(true);
    setError("");
    try {
      await api.vaultUnlock(pw);
      setPw("");
      await refreshVault();
      bump();
    } catch (e) {
      setError(String(e));
      await refreshVault();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>保险库</h1>
          <p>{vault.count} 条加密记录 · 已锁定</p>
        </div>
      </div>
      <div className="page-body">
        <div className="vault-lock">
          <div className="seal">
            <Lock size={24} />
          </div>
          <h2>保险库已锁定</h2>
          <p>输入主密码解锁后查看账号、证件、银行卡等敏感内容。</p>
          <div className="field">
            <PasswordInput
              value={pw}
              onChange={setPw}
              placeholder="输入主密码"
              autoFocus
            />
          </div>
          {error && (
            <div className="tiny" style={{ color: "var(--danger)", marginBottom: 10 }}>
              {error}
            </div>
          )}
          {cooldown > 0 && (
            <div className="notice danger" style={{ justifyContent: "center" }}>
              尝试过于频繁，请 {cooldown} 秒后再试
            </div>
          )}
          <button
            className="btn primary"
            style={{ width: "100%" }}
            onClick={unlock}
            disabled={busy || cooldown > 0 || !pw}
          >
            {busy ? "正在解锁…" : cooldown > 0 ? `请等待 ${cooldown}s` : "解锁"}
          </button>
          <p className="tiny muted" style={{ marginTop: 12, marginBottom: 0 }}>
            连续输错 5 次后进入冷却，冷却时间逐次翻倍（上限 5 分钟）
          </p>
        </div>
      </div>
    </div>
  );
}

function VaultMain() {
  const vault = useApp((s) => s.vault);
  const refreshVault = useApp((s) => s.refreshVault);
  const tags = useApp((s) => s.tags);
  const toast = useApp((s) => s.toast);
  const settings = useApp((s) => s.settings);
  const startCountdown = useApp((s) => s.startCountdown);
  const clearCountdown = useApp((s) => s.clearCountdown);
  const focusVaultId = useApp((s) => s.focusVaultId);
  const setFocusVaultId = useApp((s) => s.setFocusVaultId);

  const [items, setItems] = useState<VaultItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [type, setType] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<VaultItem | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [picker, setPicker] = useState(false);
  const [savedAt, setSavedAt] = useState("");
  const [pgen, setPgen] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [ctx, setCtx] = useState<{ x: number; y: number; type?: string; itemId?: string } | null>(null);

  const baseRef = useRef("");
  const draftRef = useRef<VaultItem | null>(null);
  draftRef.current = draft;

  const load = async () => {
    setLoading(true);
    try {
      const list = await api.vaultList();
      setItems(list);
      if (selectedId) {
        const found = list.find((i) => i.id === selectedId);
        if (found) {
          setDraft(found);
          baseRef.current = JSON.stringify(found);
        }
      }
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!focusVaultId || loading) return;
    const found = items.find((i) => i.id === focusVaultId);
    if (found) select(found);
    setFocusVaultId(null);
  }, [focusVaultId, loading, items]);

  useEffect(() => {
    if (revealed) {
      const timer = window.setTimeout(() => setRevealed(null), 15000);
      return () => window.clearTimeout(timer);
    }
  }, [revealed]);

  // 自动保存
  useEffect(() => {
    if (!draft || !draft.id || isNew) return;
    if (!draft.title.trim()) return;
    const current = JSON.stringify(draft);
    if (current === baseRef.current) return;
    const timer = window.setTimeout(async () => {
      const snapshot = current;
      const payload = withExpiry(draft);
      try {
        const updated = await api.vaultSave(payload);
        if (JSON.stringify(draftRef.current) === snapshot) {
          baseRef.current = JSON.stringify(updated);
        }
        setItems((list) => list.map((i) => (i.id === updated.id ? updated : i)));
        setSavedAt(new Date().toTimeString().slice(0, 5));
      } catch (e) {
        toast(String(e), "error");
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [draft]);

  const select = (item: VaultItem) => {
    setSelectedId(item.id);
    setDraft(item);
    setIsNew(false);
    baseRef.current = JSON.stringify(item);
    setSavedAt("");
    setRevealed(null);
  };

  const startNew = (typeKey: string) => {
    const def = typeDef(typeKey);
    if (!def) return;
    const fields = def.fields.map((f) => ({
      key: f.key,
      label: f.label,
      kind: f.kind,
      value:
        f.key === "currency"
          ? "CNY"
          : f.key === "cycle"
            ? "monthly"
            : f.key === "auto_renew"
              ? "true"
              : f.key === "next_charge"
                ? todayStr()
                : "",
      options: f.options,
      optionLabels: f.optionLabels,
    }));
    const item: VaultItem = {
      id: "",
      type: typeKey,
      title: "",
      fields,
      notes: "",
      expires_on: typeKey === "subscription" ? todayStr() : null,
      tags: [],
      created_at: "",
      updated_at: "",
    };
    setDraft(item);
    setSelectedId(null);
    setIsNew(true);
    setPicker(false);
    setSavedAt("");
  };

  const create = async () => {
    if (!draft) return;
    if (!draft.title.trim()) {
      toast("标题不能为空", "error");
      return;
    }
    try {
      const saved = await api.vaultSave(withExpiry(draft));
      setItems((list) => [saved, ...list]);
      setDraft(saved);
      baseRef.current = JSON.stringify(saved);
      setSelectedId(saved.id);
      setIsNew(false);
      setSavedAt(new Date().toTimeString().slice(0, 5));
      toast("条目已创建", "success");
      await refreshVault();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const remove = async () => {
    if (!draft?.id) return;
    try {
      await api.vaultDelete(draft.id);
      setItems((list) => list.filter((i) => i.id !== draft.id));
      setDraft(null);
      setSelectedId(null);
      toast("已移入回收站，保留 30 天", "info");
      await refreshVault();
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const copyField = async (value: string, secret: boolean) => {
    if (!value) return;
    try {
      await api.clipboardCopyText(value, secret);
      if (secret) {
        const secs = Number(settings.clipboard_clear_secs || "20");
        if (secs > 0) {
          startCountdown(secs);
          window.setTimeout(() => clearCountdown(), secs * 1000);
          toast(`已复制，${secs} 秒后自动从剪贴板清除`, "success");
        } else {
          toast("已复制", "success");
        }
      } else {
        toast("已复制", "success");
      }
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const filtered = items.filter((it) => {
    if (type !== "all" && it.type !== type) return false;
    if (tagFilter && !(it.tags ?? []).includes(tagFilter)) return false;
    if (q.trim()) {
      const term = q.trim().toLowerCase();
      const text = [
        it.title,
        it.notes,
        ...(it.tags ?? []),
        ...(it.fields ?? []).filter((f) => f.kind !== "password").map((f) => f.value),
      ]
        .join(" ")
        .toLowerCase();
      if (!text.includes(term)) return false;
    }
    return true;
  });

  const counts: Record<string, number> = {};
  items.forEach((i) => {
    counts[i.type] = (counts[i.type] ?? 0) + 1;
  });

  const def = draft ? typeDef(draft.type) : undefined;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>保险库</h1>
          <p>
            {vault.count} 条加密记录 · 已解锁
          </p>
        </div>
        <div className="spacer" />

        <button className="btn" onClick={() => api.vaultLock().then(refreshVault)}>
          <Lock size={14} /> 立即锁定
        </button>
      </div>

      <div className="page-body">
        <div className="vault-layout">
          <div className="vault-types">
            <button
              className={cn("type-btn", type === "all" && "active")}
              onClick={() => setType("all")}
              onContextMenu={(e) => {
                e.preventDefault();
                setCtx({ x: e.clientX, y: e.clientY });
              }}
            >
              <Unlock size={14} /> 全部
              <span className="cnt">{items.length}</span>
            </button>
            {VAULT_TYPES.map((t) => (
              <button
                key={t.key}
                className={cn("type-btn", type === t.key && "active")}
                onClick={() => setType(t.key)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setCtx({ x: e.clientX, y: e.clientY, type: t.key });
                }}
              >
                <TypeIcon type={t.key} size={14} /> {t.label}
                <span className="cnt">{counts[t.key] ?? 0}</span>
              </button>
            ))}

            {tags.length > 0 && (
              <>
                <div className="section-title" style={{ padding: "14px 10px 4px", margin: 0 }}>
                  标签
                </div>
                <div className="row wrap" style={{ gap: 5, padding: "0 8px" }}>
                  {tags.map((t) => (
                    <span
                      key={t.id}
                      className={cn("tag", tagFilter === t.name && "tag-c6")}
                      style={{ cursor: "pointer" }}
                      onClick={() => setTagFilter(tagFilter === t.name ? null : t.name)}
                    >
                      {t.name}
                    </span>
                  ))}
                </div>
              </>
            )}
          </div>

          <div
            className="vault-items"
            onContextMenu={(e) => {
              e.preventDefault();
              setCtx({ x: e.clientX, y: e.clientY, type: type !== "all" ? type : undefined });
            }}
          >
            <div style={{ padding: 8, borderBottom: "1px solid var(--line)" }}>
              <div style={{ position: "relative" }}>
                <Search size={14} style={{ position: "absolute", left: 10, top: 10, color: "var(--ink-3)" }} />
                <input
                  className="input"
                  style={{ paddingLeft: 30, height: 32 }}
                  placeholder="搜索标题或字段…"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                />
              </div>
            </div>
            {loading ? (
              <Empty title="正在解密…" />
            ) : filtered.length === 0 ? (
              <Empty title="没有条目" hint="右键分类或空白处新建" />
            ) : (
              filtered.map((it) => (
                <div
                  key={it.id}
                  className={cn("vault-item", selectedId === it.id && "active")}
                  onClick={() => select(it)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setCtx({
                      x: e.clientX,
                      y: e.clientY,
                      type: type !== "all" ? type : undefined,
                      itemId: it.id,
                    });
                  }}
                >
                  <div className="ico">
                    <TypeIcon type={it.type} />
                  </div>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="t" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {it.title}
                    </div>
                    <div className="s">
                      {typeLabel(it.type)} · {relativeTime(it.updated_at)}
                    </div>
                    {(it.tags ?? []).length > 0 && (
                      <div className="row wrap" style={{ gap: 4, marginTop: 3 }}>
                        {it.tags.map((t) => (
                          <span key={t} className={tagClass(t)}>
                            {t}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {it.type === "subscription" && (
                    <span className="badge">
                      {VAULT_STATUS_LABEL[fieldOf(it, "status") || "normal"] ?? "正常"}
                    </span>
                  )}
                  <button
                    className="icon-btn vault-del"
                    title="删除条目"
                    aria-label="删除条目"
                    onClick={(e) => {
                      e.stopPropagation();
                      select(it);
                      setConfirmDel(true);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="vault-detail">
            {!draft ? (
              <Empty title="选择或新建一个条目" hint="敏感字段默认打码显示" />
            ) : (
              <div className="vault-detail-inner">
                <div className="row" style={{ marginBottom: 4 }}>
                  <div className="ico" />
                  <span className="tiny muted">
                    {typeLabel(draft.type)}
                    {isNew ? " · 新建中" : ""}
                  </span>
                  <span className="grow" />
                  <span className="tiny muted">
                    {isNew ? "" : savedAt ? `已保存 ${savedAt}` : "自动保存"}
                  </span>
                  {draft.type === "subscription" && (
                    <span className="badge accent">
                      {VAULT_STATUS_LABEL[fieldOf(draft, "status") || "normal"] ?? "正常"}
                    </span>
                  )}
                </div>

                <input
                  className="input"
                  style={{ fontSize: 18, fontWeight: 650, height: 42, borderColor: "transparent", paddingLeft: 0 }}
                  placeholder="标题（必填）"
                  maxLength={200}
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
                {!draft.title.trim() && (
                  <div className="tiny" style={{ color: "var(--danger)", marginTop: 2 }}>
                    标题不能为空
                  </div>
                )}

                <div className="divider" />

                {draft.type === "custom" && <CustomFields draft={draft} onChange={setDraft} />}
                {(def?.fields ?? []).map((f) => {
                  const field = draft.fields.find((x) => x.key === f.key) ?? {
                    key: f.key,
                    label: f.label,
                    kind: f.kind,
                    value: "",
                  };
                  const setValue = (value: string) => {
                    const fields = draft.fields.some((x) => x.key === f.key)
                      ? draft.fields.map((x) => (x.key === f.key ? { ...x, value } : x))
                      : [...draft.fields, { ...field, value }];
                    const next = { ...draft, fields };
                    if (f.key === "next_charge") next.expires_on = value || null;
                    setDraft(next);
                  };
                  const isSecret = f.kind === "password";
                  const show = revealed === `${draft.id}-${f.key}`;
                  return (
                    <div className="field" key={f.key}>
                      <label>{f.label}</label>
                      {f.kind === "textarea" ? (
                        <textarea
                          className="textarea"
                          style={{ minHeight: 70 }}
                          value={field.value}
                          onChange={(e) => setValue(e.target.value)}
                        />
                      ) : f.kind === "select" ? (
                        <Select
                          value={field.value}
                          placeholder="未选择"
                          onChange={setValue}
                          options={[
                            { value: "", label: "未选择" },
                            ...(f.options ?? []).map((o) => ({ value: o, label: f.optionLabels?.[o] ?? o })),
                          ]}
                          ariaLabel={f.label}
                        />
                      ) : (
                        <div className="row" style={{ gap: 6 }}>
                          <input
                            className="input grow mono"
                            type={isSecret && !show ? "password" : f.kind === "date" ? "date" : "text"}
                            value={field.value}
                            maxLength={isSecret ? undefined : 200}
                            placeholder={f.placeholder}
                            onChange={(e) => setValue(e.target.value)}
                          />
                          {isSecret && (
                            <>
                              <button
                                className="icon-btn"
                                title={show ? "隐藏" : "显示 15 秒"}
                                onClick={() =>
                                  setRevealed(show ? null : `${draft.id}-${f.key}`)
                                }
                              >
                                {show ? <EyeOff size={15} /> : <Eye size={15} />}
                              </button>
                              <button
                                className="icon-btn"
                                title="生成密码"
                                onClick={() => setPgen(f.key)}
                              >
                                <Wand2 size={15} />
                              </button>
                            </>
                          )}
                          <button
                            className="icon-btn"
                            title="复制"
                            onClick={() => copyField(field.value, isSecret)}
                          >
                            <Copy size={15} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}

                {(def?.expiryLabel || draft.type === "custom") && (
                  <div className="field">
                    <label>{def?.expiryLabel ?? "到期日（可选）"}</label>
                    <DatePicker
                      value={draft.expires_on ?? ""}
                      onChange={(v) => setDraft({ ...draft, expires_on: v || null })}
                      placeholder="选择到期日"
                    />
                  </div>
                )}

                <div className="field">
                  <label>备注</label>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 80 }}
                    value={draft.notes}
                    onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                  />
                </div>

                <div className="field">
                  <label>标签（最多 10 个）</label>
                  <TagPicker
                    tags={draft.tags ?? []}
                    suggestions={tags}
                    onChange={(t) => setDraft({ ...draft, tags: t.slice(0, 10) })}
                  />
                </div>

                {draft.type === "subscription" && (
                  <div className="notice accent" style={{ marginTop: 16 }}>
                    <RefreshCw size={14} style={{ marginTop: 2 }} />
                    <span>
                      扣费日 {fieldOf(draft, "next_charge") || "未设置"} ·{" "}
                      {cycleLabel(fieldOf(draft, "cycle"), fieldOf(draft, "cycle_days"))} · 金额{" "}
                      {fieldOf(draft, "amount") || "0"} {fieldOf(draft, "currency") || "CNY"}
                    </span>
                  </div>
                )}

                {isNew && (
                  <div className="row" style={{ marginTop: 18 }}>
                    <div className="grow" />
                    <button className="btn" onClick={() => setDraft(null)}>
                      取消
                    </button>
                    <button className="btn primary" onClick={create}>
                      创建条目
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={[
            {
              label: ctx.type
                ? `新建${VAULT_TYPES.find((t) => t.key === ctx.type)?.label ?? ""}`
                : "新建条目",
              icon: <Plus size={13} />,
              onClick: () => (ctx.type ? startNew(ctx.type) : setPicker(true)),
            },
            ...(ctx.itemId
              ? [
                  {
                    label: "删除条目",
                    icon: <Trash2 size={13} />,
                    danger: true,
                    onClick: () => {
                      const target = items.find((x) => x.id === ctx.itemId);
                      if (target) {
                        select(target);
                        setConfirmDel(true);
                      }
                    },
                  },
                ]
              : []),
          ]}
        />
      )}

      {picker && (
        <Modal title="选择条目类型" sub="类型创建后不可更改" onClose={() => setPicker(false)} wide>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
            {VAULT_TYPES.map((t) => (
              <button
                key={t.key}
                className="card"
                style={{ padding: "14px 12px", cursor: "pointer", textAlign: "left" }}
                onClick={() => startNew(t.key)}
              >
                <div className="row" style={{ gap: 8 }}>
                  <TypeIcon type={t.key} size={16} />
                  <span style={{ fontWeight: 600 }}>{t.label}</span>
                </div>
                <div className="tiny muted" style={{ marginTop: 4 }}>
                  {t.fields
                    .filter((f) => f.kind !== "password")
                    .map((f) => f.label)
                    .slice(0, 3)
                    .join("、") || "一个加密标题"}
                </div>
              </button>
            ))}
          </div>
        </Modal>
      )}

      {pgen && draft && (
        <PasswordGenerator
          onClose={() => setPgen(null)}
          onUse={(pw) => {
            setDraft({
              ...draft,
              fields: draft.fields.map((x) => (x.key === pgen ? { ...x, value: pw } : x)),
            });
            setPgen(null);
          }}
        />
      )}

      {confirmDel && (
        <Confirm
          title="删除条目"
          message={`「${draft?.title ?? ""}」将移入回收站，保留 30 天，期间可恢复。`}
          confirmText="删除"
          danger
          onClose={() => setConfirmDel(false)}
          onConfirm={remove}
        />
      )}
    </div>
  );
}

function newFieldKey(): string {
  try {
    return `f_${crypto.randomUUID().slice(0, 8)}`;
  } catch {
    return `f_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  }
}

function CustomFields({
  draft,
  onChange,
}: {
  draft: VaultItem;
  onChange: (item: VaultItem) => void;
}) {
  const add = () => {
    if (draft.fields.length >= 30) return;
    onChange({
      ...draft,
      fields: [...draft.fields, { key: newFieldKey(), label: `字段 ${draft.fields.length + 1}`, kind: "text", value: "" }],
    });
  };
  const patch = (index: number, patch: Partial<VaultItem["fields"][number]>) => {
    onChange({ ...draft, fields: draft.fields.map((f, i) => (i === index ? { ...f, ...patch } : f)) });
  };
  return (
    <div className="field">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <label style={{ margin: 0 }}>自定义字段（1–30 个）</label>
        <button className="btn sm" onClick={add} disabled={draft.fields.length >= 30}>
          <Plus size={12} /> 添加字段
        </button>
      </div>
      {draft.fields.length === 0 && (
        <p className="tiny muted" style={{ margin: "4px 0 0" }}>
          添加字段后可填写任意结构化信息，密码类字段同样会打码
        </p>
      )}
      {draft.fields.map((f, i) => (
        <div key={f.key} style={{ border: "1px solid var(--line)", borderRadius: 8, padding: 10, marginTop: 8 }}>
          <div className="row" style={{ gap: 6 }}>
            <input
              className="input"
              style={{ height: 30, flex: "1 1 120px" }}
              placeholder="字段名"
              value={f.label}
              onChange={(e) => patch(i, { label: e.target.value })}
            />
            <Select
              size="sm"
              style={{ width: 112 }}
              value={f.kind}
              onChange={(v) => patch(i, { kind: v })}
              options={[
                { value: "text", label: "单行文本" },
                { value: "password", label: "密码" },
                { value: "textarea", label: "多行文本" },
                { value: "date", label: "日期" },
              ]}
              ariaLabel="字段类型"
            />
            <button
              className="icon-btn danger"
              title="删除字段"
              onClick={() => onChange({ ...draft, fields: draft.fields.filter((_, idx) => idx !== i) })}
            >
              <Trash2 size={14} />
            </button>
          </div>
          {f.kind === "textarea" ? (
            <textarea
              className="textarea"
              style={{ minHeight: 62, marginTop: 6 }}
              value={f.value}
              onChange={(e) => patch(i, { value: e.target.value })}
            />
          ) : (
            <input
              className="input mono"
              style={{ marginTop: 6 }}
              type={f.kind === "password" ? "password" : f.kind === "date" ? "date" : "text"}
              value={f.value}
              onChange={(e) => patch(i, { value: e.target.value })}
            />
          )}
        </div>
      ))}
    </div>
  );
}

function withExpiry(item: VaultItem): Partial<VaultItem> {
  const expires =
    item.type === "subscription" ? fieldOf(item, "next_charge") || item.expires_on : item.expires_on;
  return { ...item, expires_on: expires || null };
}
