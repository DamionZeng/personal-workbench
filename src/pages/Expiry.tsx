import { useEffect, useMemo, useState } from "react";
import {
  AlarmClock,
  Archive,
  BellRing,
  CalendarPlus,
  CheckCircle2,
  Lock,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import { useApp } from "../store";
import type { ExpiryItem, ExpiryPayload, VaultItem } from "../types";
import { cn, daysLabel, tagClass } from "../utils";
import { Confirm, ContextMenu, DatePicker, Empty, Modal, Select, TagPicker } from "../components/Common";
import { VAULT_STATUS_LABEL, fieldOf, typeLabel } from "../vaultTemplates";

const GROUPS = ["已过期", "今天", "7 天内", "30 天内", "更远"];
const CATEGORIES = ["证件", "会员", "域名", "服务器", "保单", "其他"];

function daysLeftOf(date: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(`${date}T00:00:00`);
  if (Number.isNaN(target.getTime())) return 0;
  return Math.round((target.getTime() - today.getTime()) / 86400000);
}

export function Expiry() {
  const [tab, setTab] = useState<"expiry" | "subs">("expiry");
  const [data, setData] = useState<ExpiryPayload | null>(null);
  const [subs, setSubs] = useState<{ locked: boolean; items: VaultItem[] }>({ locked: false, items: [] });
  const expiryVersion = useApp((s) => s.versions.expiry);
  const tags = useApp((s) => s.tags);
  const refreshVault = useApp((s) => s.refreshVault);
  const bump = useApp((s) => s.bump);
  const setView = useApp((s) => s.setView);
  const setFocusVaultId = useApp((s) => s.setFocusVaultId);
  const toast = useApp((s) => s.toast);

  const [edit, setEdit] = useState<Partial<ExpiryItem> | null>(null);
  const [confirm, setConfirm] = useState<{ type: "delete" | "cancel"; id: string; name: string } | null>(null);
  const [ctx, setCtx] = useState<{
    x: number;
    y: number;
    mode: "expiry" | "subs";
    category?: string;
    del?: { type: "delete" | "cancel"; id: string; name: string };
  } | null>(null);

  const newExpiry = (category = "其他") =>
    setEdit({ title: "", date: "", category, notes: "", tags: [] });

  const load = async () => {
    try {
      const [a, b] = await Promise.all([api.expiryList(), api.subscriptionList()]);
      setData(a);
      setSubs(b);
    } catch (e) {
      toast(String(e), "error");
    }
  };

  useEffect(() => {
    load();
  }, [expiryVersion]);

  const openItems = data?.open ?? [];
  const secureItems = data?.secure ?? [];
  const locked = data?.vault_locked ?? false;

  const grouped = useMemo(() => {
    const map: Record<string, any[]> = {};
    [...openItems, ...secureItems].forEach((it) => {
      const g = it.group || "更远";
      (map[g] = map[g] || []).push(it);
    });
    return map;
  }, [data]);

  const saveExpiry = async () => {
    if (!edit) return;
    try {
      if (edit.id) await api.expiryUpdate(edit.id, edit);
      else await api.expiryCreate(edit);
      setEdit(null);
      bump("expiry");
      toast("已保存", "success");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const doDelete = async () => {
    if (!confirm) return;
    try {
      if (confirm.type === "cancel") {
        await api.subscriptionAction(confirm.id, "cancelled");
      } else {
        await api.expiryDelete(confirm.id);
      }
      bump("expiry");
      toast("已删除", "info");
    } catch (e) {
      toast(String(e), "error");
    }
  };

  const subscriptionTotals = useMemo(() => {
    const map: Record<string, number> = {};
    const now = new Date();
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    subs.items.forEach((it) => {
      const status = fieldOf(it, "status") || "normal";
      if (status === "cancelled") return;
      const next = fieldOf(it, "next_charge") || it.expires_on || "";
      if (!next.startsWith(ym)) return;
      const amount = Number(fieldOf(it, "amount") || 0);
      if (!amount) return;
      const cur = fieldOf(it, "currency") || "CNY";
      map[cur] = (map[cur] ?? 0) + amount;
    });
    return Object.entries(map);
  }, [subs]);

  return (
    <div className="page">
      <div className="page-head" style={{ maxWidth: 960, width: "100%", margin: "0 auto 18px" }}>
        <div>
          <h1>到期与订阅</h1>
        </div>
        <div className="spacer" />
        <div className="seg">
          <button className={tab === "expiry" ? "on" : ""} onClick={() => setTab("expiry")}>
            <AlarmClock size={13} /> 到期
          </button>
          <button className={tab === "subs" ? "on" : ""} onClick={() => setTab("subs")}>
            <Repeat size={13} /> 订阅
          </button>
        </div>
        {tab === "expiry" && (
          <button className="btn primary" onClick={() => newExpiry()}>
            <Plus size={14} /> 新建到期项
          </button>
        )}
      </div>

      <div className="page-body">
        {tab === "expiry" ? (
          <div
            style={{ maxWidth: 960, margin: "0 auto" }}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtx({ x: e.clientX, y: e.clientY, mode: "expiry" });
            }}
          >
            {locked && (data?.vault_count ?? 0) > 0 && (
              <div className="notice warn" style={{ marginBottom: 14 }}>
                <Lock size={15} style={{ marginTop: 2 }} />
                <div>
                  保险库已锁定，其中 {(data?.secure_groups ?? []).reduce((n, g) => n + g.count, 0)} 条到期项仅以数量汇总展示。
                  <a style={{ marginLeft: 6, cursor: "pointer" }} onClick={() => setView("vault")}>
                    去解锁
                  </a>
                </div>
              </div>
            )}

            {locked && (data?.secure_groups.length ?? 0) > 0 && (
              <div className="card" style={{ marginBottom: 14 }}>
                <h3>
                  <Lock size={14} /> 保险库到期项（已锁定）
                </h3>
                {(data?.secure_groups ?? []).map((g) => (
                  <div key={g.days} className="mini-row">
                    <span>{g.group}</span>
                    <span className="time">{g.count} 条</span>
                  </div>
                ))}
              </div>
            )}

            {[...openItems, ...secureItems].length === 0 && !locked ? (
              <Empty title="暂无到期项" hint="右键空白处新建证件、域名或服务器到期提醒" />
            ) : (
              GROUPS.map((g) => {
                const rows = grouped[g] ?? [];
                if (rows.length === 0) return null;
                return (
                  <div key={g} style={{ marginBottom: 18 }}>
                    <div className="section-title" style={{ paddingLeft: 0 }}>
                      {g}
                      <span className="count" style={{ marginLeft: 6 }}>
                        {rows.length}
                      </span>
                    </div>
                    <div className="card" style={{ padding: 0 }}>
                      {rows.map((it) => (
                        <div
                          key={`${it.kind}-${it.id}`}
                          className="expiry-row"
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setCtx({
                              x: e.clientX,
                              y: e.clientY,
                              mode: "expiry",
                              category: it.category || "其他",
                              del:
                                it.kind !== "vault"
                                  ? { type: "delete", id: it.id, name: it.title }
                                  : undefined,
                            });
                          }}
                        >
                          <div className={cn("date-box", (it.days ?? 0) < 0 && "over")}>
                            <b>{String(it.date).slice(8, 10)}</b>
                            <span>{String(it.date).slice(5, 7)} 月</span>
                          </div>
                          <div className="grow" style={{ minWidth: 0 }}>
                            <div className="row" style={{ gap: 6 }}>
                              <span style={{ fontWeight: 600, fontSize: 13.5 }}>{it.title}</span>
                              {it.kind === "vault" && <span className="badge accent">保险库 · {typeLabel(it.category)}</span>}
                              {it.kind !== "vault" && it.category && <span className="badge">{it.category}</span>}
                              {(it.tags ?? []).map((t: string) => (
                                <span key={t} className={tagClass(t)}>
                                  {t}
                                </span>
                              ))}
                            </div>
                            <div className="tiny muted" style={{ marginTop: 2 }}>
                              {it.date} · {it.days < 0 ? `已过期 ${-it.days} 天` : it.days === 0 ? "今天到期" : `还有 ${it.days} 天`}
                            </div>
                          </div>
                          <div className="row" style={{ gap: 4 }}>
                            <button
                              className="btn sm"
                              title="生成任务"
                              onClick={async () => {
                                await api.expiryToTask(it.id, it.kind);
                                bump("expiry");
                                toast("已生成任务", "success");
                              }}
                            >
                              <CalendarPlus size={13} /> 任务
                            </button>
                            <button
                              className="btn sm"
                              title="归档"
                              onClick={async () => {
                                await api.expiryArchive(it.id, it.kind);
                                bump("expiry");
                              }}
                            >
                              <Archive size={13} />
                            </button>
                            {it.kind === "vault" ? (
                              <button className="btn sm" onClick={() => setView("vault")}>
                                <Pencil size={13} />
                              </button>
                            ) : (
                              <button className="btn sm" onClick={() => setEdit(it)}>
                                <Pencil size={13} />
                              </button>
                            )}
                            {it.kind !== "vault" && (
                              <button
                                className="icon-btn danger"
                                onClick={() => setConfirm({ type: "delete", id: it.id, name: it.title })}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div style={{ maxWidth: 960, margin: "0 auto" }}>
            {subs.locked ? (
              <div className="vault-lock" style={{ marginTop: 40 }}>
                <div className="seal">
                  <Lock size={24} />
                </div>
                <h2>订阅信息已加密</h2>
                <p>解锁保险库后可查看订阅金额、扣费日与续费操作。</p>
                <button className="btn primary" onClick={() => setView("vault")}>
                  去解锁
                </button>
              </div>
            ) : (
              <>
                <div className="row wrap" style={{ gap: 12, marginBottom: 16 }}>
                  {subscriptionTotals.length === 0 ? (
                    <span className="muted tiny">暂无有效订阅</span>
                  ) : (
                    subscriptionTotals.map(([cur, val]) => (
                      <div key={cur} className="card" style={{ padding: "12px 16px", minWidth: 160 }}>
                        <div className="tiny muted">本月支出（{cur}）</div>
                        <div style={{ fontSize: 22, fontWeight: 700, marginTop: 2 }}>
                          {val.toFixed(2)} <span className="tiny muted">{cur}</span>
                        </div>
                      </div>
                    ))
                  )}
                  <div className="spacer" />
                  <button className="btn" onClick={() => setView("vault")}>
                    <Plus size={14} /> 在保险库新建订阅
                  </button>
                </div>

                {subs.items.length === 0 ? (
                  <Empty title="还没有订阅记录" hint="在保险库中新建「订阅」类型的条目" />
                ) : (
                  <div className="subs-grid">
                    {subs.items.map((it) => {
                      const status = fieldOf(it, "status") || "normal";
                      const next = fieldOf(it, "next_charge") || it.expires_on || "";
                      const left = next ? daysLeftOf(next) : null;
                      const cycle = fieldOf(it, "cycle");
                      const amount = fieldOf(it, "amount");
                      const currency = fieldOf(it, "currency") || "CNY";
                      const auto = fieldOf(it, "auto_renew") === "true";
                      return (
                        <div
                          key={it.id}
                          className="card sub-card"
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setCtx({
                              x: e.clientX,
                              y: e.clientY,
                              mode: "subs",
                              del:
                                status !== "cancelled"
                                  ? { type: "cancel", id: it.id, name: it.title }
                                  : undefined,
                            });
                          }}
                        >
                          <div className="row">
                            <span style={{ fontWeight: 650, fontSize: 14 }}>{it.title}</span>
                            <span className="grow" />
                            <span
                              className={cn(
                                "badge",
                                status === "normal" ? "ok" : status === "pending" ? "warn" : status === "cancelled" ? "" : "accent"
                              )}
                            >
                              {VAULT_STATUS_LABEL[status] ?? status}
                            </span>
                          </div>
                          <div style={{ margin: "8px 0 2px", fontSize: 20, fontWeight: 700 }}>
                            {amount || "0"} <span className="tiny muted">{currency}</span>
                            <span className="tiny muted" style={{ fontWeight: 400, marginLeft: 4 }}>
                              / {cycle === "monthly" ? "月" : cycle === "quarterly" ? "季" : cycle === "yearly" ? "年" : `${fieldOf(it, "cycle_days") || "?"} 天`}
                            </span>
                          </div>
                          <div className="tiny" style={{ color: "var(--ink-2)" }}>
                            下次扣费：{next || "未设置"}
                            {left !== null && (
                              <span className={cn("due", left < 0 ? "overdue" : left <= 7 ? "today" : "")} style={{ marginLeft: 6 }}>
                                {daysLabel(left)}
                              </span>
                            )}
                          </div>
                          <div className="tiny muted" style={{ marginTop: 3 }}>
                            自动续费：{auto ? "开" : "关"} · 账号：{fieldOf(it, "account") || "—"}
                          </div>
                          <div className="row" style={{ gap: 6, marginTop: 12 }}>
                            <button
                              className="btn sm"
                              onClick={async () => {
                                await api.subscriptionAction(it.id, "renewed");
                                bump("expiry");
                                toast("已标记续费，扣费日顺延", "success");
                              }}
                            >
                              <CheckCircle2 size={13} /> 已续费
                            </button>
                            {status === "paused" || status === "cancelled" ? (
                              <button
                                className="btn sm"
                                onClick={async () => {
                                  await api.subscriptionAction(it.id, "resume");
                                  bump("expiry");
                                }}
                              >
                                <Play size={13} /> 恢复
                              </button>
                            ) : (
                              <button
                                className="btn sm"
                                onClick={async () => {
                                  await api.subscriptionAction(it.id, "pause");
                                  bump("expiry");
                                }}
                              >
                                <Pause size={13} /> 暂停
                              </button>
                            )}
                            <button
                              className="btn sm"
                              onClick={() => {
                                setFocusVaultId(it.id);
                                setView("vault");
                              }}
                            >
                              <Pencil size={13} /> 编辑
                            </button>
                            <div className="grow" />
                            {status !== "cancelled" && (
                              <button
                                className="btn sm danger"
                                onClick={() => setConfirm({ type: "cancel", id: it.id, name: it.title })}
                              >
                                <XCircle size={13} /> 取消
                              </button>
                            )}
                          </div>
                          {fieldOf(it, "cancel_info") && (
                            <div className="tiny muted" style={{ marginTop: 8 }}>
                              取消方式：{fieldOf(it, "cancel_info")}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          onClose={() => setCtx(null)}
          items={[
            ...(ctx.mode === "expiry"
              ? [
                  {
                    label: ctx.category ? `新建「${ctx.category}」到期项` : "新建到期项",
                    icon: <Plus size={13} />,
                    onClick: () => newExpiry(ctx.category),
                  },
                ]
              : []),
            ...(ctx.del
              ? [
                  {
                    label: ctx.del.type === "cancel" ? "取消订阅" : "删除到期项",
                    icon: <Trash2 size={13} />,
                    danger: true,
                    onClick: () => ctx.del && setConfirm(ctx.del),
                  },
                ]
              : []),
          ]}
        />
      )}

      {edit && (
        <Modal
          title={edit.id ? "编辑到期项" : "新建到期项"}
          sub={edit.id ? undefined : "记录证件、域名或服务器的到期时间"}
          drawer
          onClose={() => setEdit(null)}
          footer={
            <>
              <button className="btn" onClick={() => setEdit(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={!edit.title?.trim() || !edit.date}
                onClick={saveExpiry}
              >
                保存
              </button>
            </>
          }
        >
          <div className="field">
            <label>标题</label>
            <input
              className="input"
              autoFocus
              value={edit.title ?? ""}
              onChange={(e) => setEdit({ ...edit, title: e.target.value })}
              placeholder="如：护照到期"
            />
          </div>
          <div className="row" style={{ gap: 14, alignItems: "flex-start" }}>
            <div className="field grow">
              <label>到期日期</label>
              <DatePicker
                value={edit.date ?? ""}
                onChange={(v) => setEdit({ ...edit, date: v })}
                placeholder="选择到期日期"
              />
            </div>
            <div className="field grow">
              <label>分类</label>
              <Select
                value={edit.category ?? "其他"}
                onChange={(v) => setEdit({ ...edit, category: v })}
                options={CATEGORIES.map((c) => ({ value: c, label: c }))}
                ariaLabel="分类"
              />
            </div>
          </div>
          <div className="field">
            <label>备注</label>
            <textarea
              className="textarea"
              value={edit.notes ?? ""}
              onChange={(e) => setEdit({ ...edit, notes: e.target.value })}
            />
          </div>
          <div className="field">
            <label>标签</label>
            <TagPicker
              tags={edit.tags ?? []}
              suggestions={tags}
              onChange={(t) => setEdit({ ...edit, tags: t })}
            />
          </div>
        </Modal>
      )}

      {confirm && (
        <Confirm
          title={confirm.type === "cancel" ? "取消订阅" : "删除到期项"}
          message={
            confirm.type === "cancel"
              ? `「${confirm.name}」将标记为已取消，不再生成续费提醒。`
              : `「${confirm.name}」将移入回收站。`
          }
          confirmText={confirm.type === "cancel" ? "取消订阅" : "删除"}
          danger
          onClose={() => setConfirm(null)}
          onConfirm={doDelete}
        />
      )}
    </div>
  );
}
